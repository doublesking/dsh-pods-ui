/**
 * 外部 IM 消息桥接模块（支持飞书/Lark、企业微信、钉钉、Slack、Discord 与通用 Webhook）：
 * - 配置保存在 $DSH_HOME/pod-im-bridge.json（权限 0600），位于工作区之外，不进 memory/ 与 Git；
 * - GET 状态接口绝不回显原始 Webhook URL 或签名密钥，仅返回掩码与布尔标志；
 * - SSRF 防护：强制 https://，拒绝 localhost / 内网段 / 链路本地地址；
 * - 外发脱敏：发往外部 IM 的正文一律先过 redactSecrets()，防止意外泄露密钥。
 */
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { atomicWriteFile0600 } from "./memory-store.js";
import { maskWebhookUrl, redactSecrets } from "./redact.js";

export const BRIDGE_PROVIDERS = Object.freeze([
	{ id: "feishu", label: "飞书 / Lark 机器人", supportsSecret: true, placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/..." },
	{ id: "wecom", label: "企业微信机器人", supportsSecret: false, placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." },
	{ id: "dingtalk", label: "钉钉机器人", supportsSecret: true, placeholder: "https://oapi.dingtalk.com/robot/send?access_token=..." },
	{ id: "slack", label: "Slack Incoming Webhook", supportsSecret: false, placeholder: "https://hooks.slack.com/services/..." },
	{ id: "discord", label: "Discord Webhook", supportsSecret: false, placeholder: "https://discord.com/api/webhooks/..." },
	{ id: "custom", label: "自定义 HTTPS Webhook", supportsSecret: false, placeholder: "https://example.com/webhook" }
]);

const PROVIDER_IDS = new Set(BRIDGE_PROVIDERS.map((p) => p.id));
const ALLOWED_EVENTS = new Set(["sentinel_alert", "digest", "manual"]);
const BRIDGE_TIMEOUT_MS = 10000;

export function bridgeConfigPath(dshHome) {
	return path.join(dshHome, "pod-im-bridge.json");
}

function isPrivateOrLocalIp(host) {
	const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
	if (clean === "localhost" || clean.endsWith(".localhost") || clean.endsWith(".local") || clean.endsWith(".internal")) {
		return true;
	}
	const ipKind = net.isIP(clean);
	if (ipKind === 4) {
		const [a, b] = clean.split(".").map((n) => Number.parseInt(n, 10));
		if (a === 10 || a === 127 || a === 0) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
	}
	if (ipKind === 6) {
		if (clean === "::1" || clean === "::" || clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("fe80:")) {
			return true;
		}
	}
	return false;
}

/** 校验外发 Webhook URL（仅允许公网 HTTPS，防止 SSRF）。 */
export function validateWebhookUrl(raw) {
	if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: "Webhook URL 不能为空" };
	let parsed;
	try {
		parsed = new URL(raw.trim());
	} catch {
		return { ok: false, error: "Webhook URL 格式无效" };
	}
	if (parsed.protocol !== "https:") return { ok: false, error: "仅允许使用 https:// 协议的 Webhook URL" };
	if (parsed.username || parsed.password) return { ok: false, error: "Webhook URL 不能包含内嵌账号密码" };
	if (isPrivateOrLocalIp(parsed.hostname)) return { ok: false, error: "安全限制：拒绝指向本机或内网地址的 Webhook" };
	return { ok: true, url: parsed.toString() };
}

export async function loadBridgeConfig(dshHome) {
	const file = bridgeConfigPath(dshHome);
	const fallback = { enabled: false, provider: "feishu", webhookUrl: "", secret: "", events: ["sentinel_alert", "manual"], updatedAt: null };
	if (!existsSync(file)) return fallback;
	try {
		const raw = JSON.parse(await readFile(file, "utf8"));
		return {
			enabled: raw?.enabled === true,
			provider: PROVIDER_IDS.has(raw?.provider) ? raw.provider : "feishu",
			webhookUrl: typeof raw?.webhookUrl === "string" ? raw.webhookUrl : "",
			secret: typeof raw?.secret === "string" ? raw.secret : "",
			events: Array.isArray(raw?.events) ? raw.events.filter((e) => ALLOWED_EVENTS.has(e)) : ["sentinel_alert", "manual"],
			updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null
		};
	} catch {
		return fallback;
	}
}

/** 返回给浏览器的只读状态视图：绝不返回原始 webhookUrl 或 secret。 */
export function publicBridgeStatus(cfg) {
	return {
		configured: cfg.webhookUrl !== "",
		enabled: cfg.enabled === true && cfg.webhookUrl !== "",
		provider: cfg.provider,
		webhookMask: maskWebhookUrl(cfg.webhookUrl),
		hasSecret: cfg.secret !== "",
		events: cfg.events,
		updatedAt: cfg.updatedAt,
		providers: BRIDGE_PROVIDERS
	};
}

/** 保存 IM 桥接配置（0600 原子写盘；若前端未重填 webhookUrl/secret 则沿用已有值）。 */
export async function saveBridgeConfig(dshHome, patch = {}) {
	const current = await loadBridgeConfig(dshHome);
	const provider = PROVIDER_IDS.has(patch.provider) ? patch.provider : current.provider;
	const enabled = typeof patch.enabled === "boolean" ? patch.enabled : current.enabled;
	const events = Array.isArray(patch.events)
		? [...new Set(patch.events.filter((e) => ALLOWED_EVENTS.has(e)))]
		: current.events;

	let webhookUrl = current.webhookUrl;
	if (patch.clearWebhook === true) {
		webhookUrl = "";
	} else if (typeof patch.webhookUrl === "string" && patch.webhookUrl.trim() !== "") {
		const check = validateWebhookUrl(patch.webhookUrl);
		if (!check.ok) return { ok: false, status: 400, error: check.error };
		webhookUrl = check.url;
	}

	let secret = current.secret;
	if (patch.clearSecret === true) {
		secret = "";
	} else if (typeof patch.secret === "string" && patch.secret.trim() !== "") {
		secret = patch.secret.trim();
	}

	if (enabled && webhookUrl === "") {
		return { ok: false, status: 400, error: "启用外部 IM 桥接前，请先填写有效的 HTTPS Webhook URL" };
	}

	const next = {
		enabled,
		provider,
		webhookUrl,
		secret,
		events: events.length > 0 ? events : ["manual"],
		updatedAt: new Date().toISOString()
	};
	await atomicWriteFile0600(bridgeConfigPath(dshHome), `${JSON.stringify(next, null, 2)}\n`);
	return { ok: true, status: 200, bridge: publicBridgeStatus(next) };
}

/** 构造各 IM 平台请求体与签名（所有正文均已做密钥脱敏）。 */
export function buildBridgeRequest({ provider, webhookUrl, secret, title, text, nowMs = Date.now() }) {
	const safeTitle = redactSecrets(String(title ?? "DSH Pod 通知")).text.slice(0, 120);
	const safeText = redactSecrets(String(text ?? "")).text.slice(0, 3500);
	const combined = safeTitle ? `${safeTitle}\n\n${safeText}` : safeText;

	if (provider === "feishu") {
		const body = {
			msg_type: "text",
			content: { text: combined }
		};
		if (secret) {
			const timestamp = String(Math.floor(nowMs / 1000));
			const sign = createHmac("sha256", `${timestamp}\n${secret}`).update("").digest("base64");
			body.timestamp = timestamp;
			body.sign = sign;
		}
		return { url: webhookUrl, body };
	}

	if (provider === "dingtalk") {
		let url = webhookUrl;
		if (secret) {
			const timestamp = String(nowMs);
			const sign = createHmac("sha256", secret).update(`${timestamp}\n${secret}`).digest("base64");
			const sep = url.includes("?") ? "&" : "?";
			url = `${url}${sep}timestamp=${encodeURIComponent(timestamp)}&sign=${encodeURIComponent(sign)}`;
		}
		return {
			url,
			body: { msgtype: "text", text: { content: combined } }
		};
	}

	if (provider === "wecom") {
		return {
			url: webhookUrl,
			body: { msgtype: "text", text: { content: combined } }
		};
	}

	if (provider === "discord") {
		return {
			url: webhookUrl,
			body: { content: combined.slice(0, 1950) }
		};
	}

	if (provider === "slack") {
		return {
			url: webhookUrl,
			body: { text: combined }
		};
	}

	return {
		url: webhookUrl,
		body: { source: "dsh-pod-ui", title: safeTitle, text: safeText, sentAt: new Date(nowMs).toISOString() }
	};
}

/** 发送消息到已配置的外部 IM Webhook。 */
export async function sendBridgeMessage(dshHome, { title, text, allowDisabled = false, fetchImpl = globalThis.fetch } = {}) {
	const cfg = await loadBridgeConfig(dshHome);
	if (cfg.webhookUrl === "") {
		return { ok: false, status: 400, error: "尚未配置外部 IM Webhook URL" };
	}
	if (!allowDisabled && !cfg.enabled) {
		return { ok: false, status: 400, error: "外部 IM 桥接当前未启用" };
	}
	const check = validateWebhookUrl(cfg.webhookUrl);
	if (!check.ok) return { ok: false, status: 400, error: check.error };

	const req = buildBridgeRequest({
		provider: cfg.provider,
		webhookUrl: check.url,
		secret: cfg.secret,
		title,
		text
	});

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
	try {
		const res = await fetchImpl(req.url, {
			method: "POST",
			headers: { "content-type": "application/json;charset=utf-8" },
			body: JSON.stringify(req.body),
			signal: controller.signal
		});
		const respText = await res.text().catch(() => "");
		if (!res.ok) {
			return { ok: false, status: 502, httpStatus: res.status, error: `IM 网关返回 HTTP ${res.status}: ${respText.slice(0, 160)}` };
		}
		// 飞书 / 钉钉 / 企业微信在 HTTP 200 时可能返回非 0 code / errcode
		try {
			const parsed = JSON.parse(respText);
			if (typeof parsed?.code === "number" && parsed.code !== 0) {
				return { ok: false, status: 502, httpStatus: res.status, error: `IM 返回错误码 ${parsed.code}: ${parsed.msg ?? ""}` };
			}
			if (typeof parsed?.errcode === "number" && parsed.errcode !== 0) {
				return { ok: false, status: 502, httpStatus: res.status, error: `IM 返回错误码 ${parsed.errcode}: ${parsed.errmsg ?? ""}` };
			}
		} catch {
			// non-json 200 body (e.g. Slack "ok", Discord 204) is valid
		}
		return { ok: true, status: 200, httpStatus: res.status, provider: cfg.provider };
	} catch (error) {
		return { ok: false, status: 502, error: `请求外部 IM 失败：${error?.name === "AbortError" ? "超时（10s）" : String(error?.message ?? error)}` };
	} finally {
		clearTimeout(timer);
	}
}
