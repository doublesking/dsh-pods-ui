/**
 * 宿主密文保险箱与代理注入（Host Secret Vault，灵感来自 Tobs decisions/secrets.md）：
 * - 密文落盘在 $DSH_HOME/pod-secrets.vault.json（0600），使用 AES-256-GCM 加密，主密钥独立存于 $DSH_HOME/pod-secrets.key（0600）；
 * - 绝不放进 workDir、memory/ 或 Git；API 列表接口永不回显明文；
 * - 支持 Agent 发起「密文申请单」（pending request），在 UI「待你拍板」与控制台弹出专用密文输入卡，由用户填写后直接加密落库，不经聊天上下文；
 * - 每次轮换/撤销递增 version，撤销立刻清除密文并使旧引用失效；
 * - 固定宿主消费者 secretHttpFetch：强制公网 HTTPS + allowedHosts 白名单 + 自动擦除响应中意外回显的密文。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateWebhookUrl } from "./im-bridge.js";
import { atomicWriteFile0600 } from "./memory-store.js";

const SECRET_ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
const ENV_VAR_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const HOST_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const MAX_SECRET_VALUE_BYTES = 16 * 1024;

export function vaultFilePath(dshHome) {
	return path.join(dshHome, "pod-secrets.vault.json");
}

export function vaultKeyPath(dshHome) {
	return path.join(dshHome, "pod-secrets.key");
}

export function normalizeSecretId(raw) {
	if (typeof raw !== "string") return "";
	return raw.trim().toLowerCase();
}

export function normalizeAllowedHosts(hosts) {
	const arr = Array.isArray(hosts)
		? hosts
		: typeof hosts === "string"
			? hosts.split(/[\s,;]+/)
			: [];
	const out = [];
	for (const item of arr) {
		const h = String(item ?? "").trim().toLowerCase();
		if (h !== "" && HOST_RE.test(h) && !out.includes(h)) out.push(h);
	}
	return out;
}

export function hostMatchesAllowed(hostname, allowedHosts = []) {
	if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) return false;
	const target = String(hostname ?? "").toLowerCase();
	for (const rule of allowedHosts) {
		const clean = String(rule ?? "").toLowerCase();
		if (clean.startsWith("*.")) {
			const suffix = clean.slice(1); // .example.com
			if (target.endsWith(suffix) && target.length > suffix.length) return true;
		} else if (target === clean) {
			return true;
		}
	}
	return false;
}

async function ensureMasterKey(dshHome) {
	const keyFile = vaultKeyPath(dshHome);
	if (existsSync(keyFile)) {
		const raw = (await readFile(keyFile, "utf8")).trim();
		const buf = Buffer.from(raw, "base64");
		if (buf.length === 32) return buf;
	}
	const key = randomBytes(32);
	await writeFile(keyFile, `${key.toString("base64")}\n`, { encoding: "utf8", mode: 0o600 });
	await chmod(keyFile, 0o600).catch(() => {});
	return key;
}

function encryptValue(plaintext, key) {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return {
		alg: "aes-256-gcm",
		iv: iv.toString("base64"),
		tag: tag.toString("base64"),
		ct: encrypted.toString("base64")
	};
}

function decryptValue(blob, key) {
	if (!blob || blob.alg !== "aes-256-gcm") throw new Error("unsupported ciphertext format");
	const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.iv, "base64"));
	decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
	const plain = Buffer.concat([decipher.update(Buffer.from(blob.ct, "base64")), decipher.final()]);
	return plain.toString("utf8");
}

async function loadVaultRaw(dshHome) {
	const file = vaultFilePath(dshHome);
	if (!existsSync(file)) return { schema: "dsh-pod-vault/v1", secrets: {}, requests: {} };
	try {
		const parsed = JSON.parse(await readFile(file, "utf8"));
		return {
			schema: "dsh-pod-vault/v1",
			secrets: parsed?.secrets && typeof parsed.secrets === "object" ? parsed.secrets : {},
			requests: parsed?.requests && typeof parsed.requests === "object" ? parsed.requests : {}
		};
	} catch {
		return { schema: "dsh-pod-vault/v1", secrets: {}, requests: {} };
	}
}

async function saveVaultRaw(dshHome, vault) {
	await atomicWriteFile0600(vaultFilePath(dshHome), `${JSON.stringify(vault, null, 2)}\n`);
}

function toPublicEntry(id, rec) {
	return {
		id,
		label: rec.label || id,
		envVar: rec.envVar || "",
		allowedHosts: Array.isArray(rec.allowedHosts) ? rec.allowedHosts : [],
		version: Number(rec.version) || 1,
		configured: Boolean(rec.ciphertext),
		revoked: rec.revoked === true,
		createdAt: rec.createdAt ?? null,
		updatedAt: rec.updatedAt ?? null,
		lastUsedAt: rec.lastUsedAt ?? null
	};
}

/** 列出全部密文元数据与待填写申请单（严禁返回任何密文或明文）。 */
export async function listVaultStatus(dshHome) {
	const vault = await loadVaultRaw(dshHome);
	const secrets = Object.entries(vault.secrets)
		.map(([id, rec]) => toPublicEntry(id, rec))
		.sort((a, b) => a.id.localeCompare(b.id));
	const requests = Object.entries(vault.requests)
		.map(([id, req]) => ({
			id,
			label: req.label || id,
			reason: req.reason || "",
			envVar: req.envVar || "",
			allowedHosts: Array.isArray(req.allowedHosts) ? req.allowedHosts : [],
			requestedBy: req.requestedBy || "Pod",
			createdAt: req.createdAt ?? null
		}))
		.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
	return { secrets, requests };
}

/** 创建一条「密文输入申请单」（供模块或用户在 UI 卡片中填写，不进对话上下文）。 */
export async function createSecretRequest(dshHome, { id, label = "", reason = "", envVar = "", allowedHosts = [], requestedBy = "Pod" } = {}) {
	const cleanId = normalizeSecretId(id);
	if (!SECRET_ID_RE.test(cleanId)) {
		return { ok: false, status: 400, error: "密文 ID 仅允许 2-48 位小写字母、数字、点、横杠或下划线" };
	}
	const cleanEnv = typeof envVar === "string" && envVar.trim() !== "" ? envVar.trim().toUpperCase() : "";
	if (cleanEnv !== "" && !ENV_VAR_RE.test(cleanEnv)) {
		return { ok: false, status: 400, error: "环境变量名须为大写字母开头（如 OPENAI_API_KEY）" };
	}
	const vault = await loadVaultRaw(dshHome);
	vault.requests[cleanId] = {
		label: typeof label === "string" && label.trim() !== "" ? label.trim().slice(0, 64) : cleanId,
		reason: typeof reason === "string" ? reason.trim().slice(0, 200) : "",
		envVar: cleanEnv,
		allowedHosts: normalizeAllowedHosts(allowedHosts),
		requestedBy: typeof requestedBy === "string" && requestedBy.trim() !== "" ? requestedBy.trim().slice(0, 32) : "Pod",
		createdAt: new Date().toISOString()
	};
	await saveVaultRaw(dshHome, vault);
	return { ok: true, status: 200, request: { id: cleanId, ...vault.requests[cleanId] } };
}

/** 取消/忽略一条待填写申请单。 */
export async function dismissSecretRequest(dshHome, id) {
	const cleanId = normalizeSecretId(id);
	const vault = await loadVaultRaw(dshHome);
	if (!vault.requests[cleanId]) return { ok: false, status: 404, error: "申请单不存在" };
	delete vault.requests[cleanId];
	await saveVaultRaw(dshHome, vault);
	return { ok: true, status: 200 };
}

/**
 * 写入或轮换一条密文（仅宿主机加密落库；完成后自动结清同 ID 的待填申请单）。
 * 注意：绝不在返回值中回显 value。
 */
export async function setSecret(dshHome, { id, value, label = "", envVar = "", allowedHosts = [] } = {}) {
	const cleanId = normalizeSecretId(id);
	if (!SECRET_ID_RE.test(cleanId)) {
		return { ok: false, status: 400, error: "密文 ID 仅允许 2-48 位小写字母、数字、点、横杠或下划线" };
	}
	if (typeof value !== "string" || value.length === 0) {
		return { ok: false, status: 400, error: "密文内容不能为空" };
	}
	if (Buffer.byteLength(value, "utf8") > MAX_SECRET_VALUE_BYTES) {
		return { ok: false, status: 413, error: `密文超过 ${MAX_SECRET_VALUE_BYTES} 字节上限` };
	}
	const cleanEnv = typeof envVar === "string" && envVar.trim() !== "" ? envVar.trim().toUpperCase() : "";
	if (cleanEnv !== "" && !ENV_VAR_RE.test(cleanEnv)) {
		return { ok: false, status: 400, error: "环境变量名须为大写字母开头（如 OPENAI_API_KEY）" };
	}

	const key = await ensureMasterKey(dshHome);
	const vault = await loadVaultRaw(dshHome);
	const prev = vault.secrets[cleanId];
	const req = vault.requests[cleanId];
	const now = new Date().toISOString();
	const hosts = normalizeAllowedHosts(allowedHosts);

	vault.secrets[cleanId] = {
		label: (typeof label === "string" && label.trim() !== "" ? label.trim() : (prev?.label || req?.label || cleanId)).slice(0, 64),
		envVar: cleanEnv || prev?.envVar || req?.envVar || "",
		allowedHosts: hosts.length > 0 ? hosts : (prev?.allowedHosts ?? req?.allowedHosts ?? []),
		version: (Number(prev?.version) || 0) + 1,
		revoked: false,
		ciphertext: encryptValue(value, key),
		createdAt: prev?.createdAt ?? now,
		updatedAt: now,
		lastUsedAt: prev?.lastUsedAt ?? null
	};
	delete vault.requests[cleanId];
	await saveVaultRaw(dshHome, vault);
	return { ok: true, status: 200, secret: toPublicEntry(cleanId, vault.secrets[cleanId]) };
}

/** 立即撤销密文：立刻擦除密文负载并递增版本号，任何旧引用即时失效。 */
export async function revokeSecret(dshHome, id) {
	const cleanId = normalizeSecretId(id);
	const vault = await loadVaultRaw(dshHome);
	const prev = vault.secrets[cleanId];
	if (!prev) return { ok: false, status: 404, error: "密文不存在" };
	vault.secrets[cleanId] = {
		...prev,
		ciphertext: null,
		revoked: true,
		version: (Number(prev.version) || 1) + 1,
		updatedAt: new Date().toISOString()
	};
	await saveVaultRaw(dshHome, vault);
	return { ok: true, status: 200, secret: toPublicEntry(cleanId, vault.secrets[cleanId]) };
}

/** 仅供宿主侧受信任消费者（secretHttpFetch / secret-exec.js）在内存中读取明文并更新 lastUsedAt。 */
export async function resolveSecretForHost(dshHome, id, { expectedVersion = null } = {}) {
	const cleanId = normalizeSecretId(id);
	const vault = await loadVaultRaw(dshHome);
	const rec = vault.secrets[cleanId];
	if (!rec || rec.revoked || !rec.ciphertext) {
		throw Object.assign(new Error(`密文 ${cleanId} 不存在或已撤销`), { status: 404 });
	}
	if (expectedVersion !== null && Number(rec.version) !== Number(expectedVersion)) {
		throw Object.assign(new Error(`密文 ${cleanId} 版本已轮换（期望 v${expectedVersion}，当前 v${rec.version}）`), { status: 409 });
	}
	const key = await ensureMasterKey(dshHome);
	const value = decryptValue(rec.ciphertext, key);
	rec.lastUsedAt = new Date().toISOString();
	await saveVaultRaw(dshHome, vault).catch(() => {});
	return {
		id: cleanId,
		value,
		envVar: rec.envVar || "",
		allowedHosts: Array.isArray(rec.allowedHosts) ? rec.allowedHosts : [],
		version: Number(rec.version) || 1
	};
}

/** 从返回文本中强力擦除本次注入的密文原文（防止上游接口把请求头回显给模型）。 */
export function scrubSecretValue(text, secretValue) {
	if (typeof text !== "string" || typeof secretValue !== "string" || secretValue.length < 4) return String(text ?? "");
	return text.split(secretValue).join(`«vault-redacted ${secretValue.length} chars»`);
}

/**
 * 宿主代理 HTTP 消费者（secret_http）：
 * 仅允许公网 HTTPS 且命中该密文的 allowedHosts 白名单；自动注入请求头并擦除响应中的密文回显。
 */
export async function secretHttpFetch(dshHome, {
	secretId,
	url,
	method = "GET",
	headerName = "Authorization",
	headerPrefix = "Bearer ",
	headers = {},
	body = undefined,
	expectedVersion = null,
	fetchImpl = globalThis.fetch
} = {}) {
	const urlCheck = validateWebhookUrl(url);
	if (!urlCheck.ok) return { ok: false, status: 400, error: urlCheck.error };

	let resolved;
	try {
		resolved = await resolveSecretForHost(dshHome, secretId, { expectedVersion });
	} catch (error) {
		return { ok: false, status: error.status ?? 404, error: String(error.message ?? error) };
	}

	const hostname = new URL(urlCheck.url).hostname;
	if (!hostMatchesAllowed(hostname, resolved.allowedHosts)) {
		return {
			ok: false,
			status: 403,
			error: `安全拦截：目标域名 ${hostname} 不在密文 ${resolved.id} 的 allowedHosts 白名单内`
		};
	}

	const cleanHeader = String(headerName || "Authorization").replace(/[\r\n:]/g, "").trim();
	const outHeaders = { ...(headers && typeof headers === "object" ? headers : {}) };
	outHeaders[cleanHeader] = `${headerPrefix ?? ""}${resolved.value}`;

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10000);
	try {
		const res = await fetchImpl(urlCheck.url, {
			method: String(method || "GET").toUpperCase(),
			headers: outHeaders,
			body: body !== undefined && body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
			signal: controller.signal
		});
		const rawText = await res.text().catch(() => "");
		return {
			ok: res.ok,
			status: res.ok ? 200 : 502,
			httpStatus: res.status,
			bodyPreview: scrubSecretValue(rawText.slice(0, 1200), resolved.value)
		};
	} catch (error) {
		const msg = scrubSecretValue(String(error?.message ?? error), resolved.value);
		return { ok: false, status: 502, error: `secret_http 请求失败：${msg}` };
	} finally {
		clearTimeout(timer);
	}
}
