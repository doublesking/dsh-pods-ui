/**
 * 记忆治理与 Git 演化后端（dsh-pod-ui 3.2.0）：
 * - INDEX.md 加载预算计算（默认 200 行 / 24 KB，80% 预警、超限截断提醒）
 * - 安全读写：白名单文件名、禁止软链接穿越、0600 原子写盘、写前密钥脱敏、乐观锁防覆盖 Agent 新写入
 * - Git 记忆演化：懒初始化 workDir/memory/.git，自动快照 Agent 改动，支持历史列表、单次 Diff、安全回滚
 * - 一键归档：将超预算的旧条目先原子写入 memory/archive.md，再裁剪 INDEX.md
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { redactSecrets, scanSecrets } from "./redact.js";

const execFileAsync = promisify(execFile);

export const MEMORY_BUDGET_LINES = 200;
export const MEMORY_BUDGET_BYTES = 24 * 1024;
export const MAX_MEMORY_FILE_BYTES = 512 * 1024;

const MEMORY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.md$/;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const GIT_TIMEOUT_MS = 10000;

export function validMemoryName(name) {
	return typeof name === "string" && MEMORY_NAME_RE.test(name) && !name.includes("..");
}

export function hashText(text) {
	return createHash("sha256").update(typeof text === "string" ? text : "", "utf8").digest("hex");
}

export function computeMemoryBudget(text, { maxLines = MEMORY_BUDGET_LINES, maxBytes = MEMORY_BUDGET_BYTES } = {}) {
	const raw = typeof text === "string" ? text : "";
	const lines = raw.length === 0 ? 0 : raw.split(/\r?\n/).length;
	const bytes = Buffer.byteLength(raw, "utf8");
	const lineRatio = maxLines > 0 ? lines / maxLines : 0;
	const byteRatio = maxBytes > 0 ? bytes / maxBytes : 0;
	const ratio = Math.max(lineRatio, byteRatio);
	const level = lines > maxLines || bytes > maxBytes ? "over" : ratio >= 0.8 ? "warn" : "ok";
	const truncatedLines = Math.max(0, lines - maxLines);
	return { lines, bytes, maxLines, maxBytes, lineRatio, byteRatio, ratio, level, truncatedLines };
}

function memoryDirOf(workDir) {
	return path.join(workDir, "memory");
}

async function resolveSafeMemoryPath(workDir, name) {
	if (typeof workDir !== "string" || !path.isAbsolute(workDir)) {
		throw Object.assign(new Error("invalid workDir"), { status: 400 });
	}
	if (!validMemoryName(name)) {
		throw Object.assign(new Error("invalid memory file name"), { status: 400 });
	}
	const dir = memoryDirOf(workDir);
	const full = path.join(dir, name);
	if (path.dirname(full) !== dir) {
		throw Object.assign(new Error("path escapes memory dir"), { status: 400 });
	}
	if (existsSync(full)) {
		const st = await lstat(full);
		if (st.isSymbolicLink() || !st.isFile()) {
			throw Object.assign(new Error("symlinks and non-files are not allowed"), { status: 400 });
		}
	}
	return { dir, full };
}

/** 原子写盘（0600 属主读写），避免写半截损坏或权限过宽。 */
export async function atomicWriteFile0600(filePath, content) {
	const dir = path.dirname(filePath);
	await mkdir(dir, { recursive: true, mode: 0o750 });
	const tmp = path.join(dir, `.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);
	try {
		await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
		await chmod(tmp, 0o600).catch(() => {});
		await rename(tmp, filePath);
	} catch (error) {
		await unlink(tmp).catch(() => {});
		throw error;
	}
}

async function runGit(cwd, args) {
	const { stdout, stderr } = await execFileAsync("git", args, {
		cwd,
		timeout: GIT_TIMEOUT_MS,
		maxBuffer: 2 * 1024 * 1024,
		env: {
			...process.env,
			GIT_TERMINAL_PROMPT: "0",
			LC_ALL: "C"
		}
	});
	return { stdout, stderr };
}

async function listMemoryMarkdownNames(memoryDir) {
	if (!existsSync(memoryDir)) return [];
	const entries = await readdir(memoryDir, { withFileTypes: true });
	return entries
		.filter((e) => e.isFile() && validMemoryName(e.name))
		.map((e) => e.name)
		.sort((a, b) => (a === "INDEX.md" ? -1 : b === "INDEX.md" ? 1 : a.localeCompare(b)));
}

/**
 * 确保 workDir/memory/.git 已初始化，只追踪 memory/*.md。
 * 若宿主机没装 git，静默返回 { available: false }，不影响基础读写。
 */
export async function ensureMemoryGit(workDir) {
	const dir = memoryDirOf(workDir);
	await mkdir(dir, { recursive: true, mode: 0o750 });
	try {
		await runGit(dir, ["--version"]);
	} catch {
		return { available: false };
	}

	const gitDir = path.join(dir, ".git");
	if (!existsSync(gitDir)) {
		await runGit(dir, ["init", "-q"]);
		await runGit(dir, ["config", "user.name", "DSH Pod"]);
		await runGit(dir, ["config", "user.email", "pod@dsh.local"]);
		await runGit(dir, ["config", "core.quotepath", "false"]);
		const giPath = path.join(dir, ".gitignore");
		if (!existsSync(giPath)) {
			await writeFile(giPath, ".tmp.*\n*.swp\n*.bak\n", { encoding: "utf8", mode: 0o644 });
		}
		const names = await listMemoryMarkdownNames(dir);
		if (names.length > 0) {
			await runGit(dir, ["add", "--", ...names]);
			const st = await runGit(dir, ["status", "--porcelain", "--", ...names]);
			if (st.stdout.trim() !== "") {
				await runGit(dir, ["commit", "-q", "-m", "init: memory baseline"]);
			}
		}
	} else {
		await runGit(dir, ["config", "core.quotepath", "false"]).catch(() => {});
		const hasName = await runGit(dir, ["config", "--get", "user.name"]).catch(() => ({ stdout: "" }));
		if (hasName.stdout.trim() === "") {
			await runGit(dir, ["config", "user.name", "DSH Pod"]);
			await runGit(dir, ["config", "user.email", "pod@dsh.local"]);
		}
	}
	return { available: true, dir };
}

/** 把 Agent 或外部未提交的 memory/*.md 变更拍成一个快照 commit，保证每一步都能看 diff 和回滚。 */
export async function snapshotMemoryIfDirty(workDir, message = "auto: agent memory update") {
	const git = await ensureMemoryGit(workDir);
	if (!git.available) return { committed: false, gitAvailable: false };
	const names = await listMemoryMarkdownNames(git.dir);
	if (names.length > 0) {
		await runGit(git.dir, ["add", "-A", "--", "*.md"]).catch(() => runGit(git.dir, ["add", "--", ...names]));
	} else {
		await runGit(git.dir, ["add", "-A", "--", "*.md"]).catch(() => {});
	}
	const status = await runGit(git.dir, ["status", "--porcelain", "--", "*.md"]);
	if (status.stdout.trim() === "") return { committed: false, gitAvailable: true };
	await runGit(git.dir, ["commit", "-q", "-m", message]);
	const rev = await runGit(git.dir, ["rev-parse", "HEAD"]);
	return { committed: true, gitAvailable: true, commit: rev.stdout.trim() };
}

export async function getMemoryOverview(workDir) {
	const dir = memoryDirOf(workDir);
	const names = await listMemoryMarkdownNames(dir);
	const files = [];
	let indexBudget = computeMemoryBudget("");
	let totalSecrets = 0;

	for (const name of names) {
		const full = path.join(dir, name);
		try {
			const st = await lstat(full);
			if (st.isSymbolicLink() || !st.isFile()) continue;
			const text = await readFile(full, "utf8");
			const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
			const bytes = Buffer.byteLength(text, "utf8");
			const secrets = scanSecrets(text);
			totalSecrets += secrets.length;
			if (name === "INDEX.md") indexBudget = computeMemoryBudget(text);
			files.push({
				name,
				path: `memory/${name}`,
				lines,
				bytes,
				mtimeMs: Math.round(st.mtimeMs),
				hash: hashText(text),
				secretCount: secrets.length
			});
		} catch {
			// skip unreadable file
		}
	}

	let gitAvailable = false;
	let commitCount = 0;
	let dirty = false;
	try {
		const git = await ensureMemoryGit(workDir);
		gitAvailable = git.available;
		if (gitAvailable) {
			const countRes = await runGit(git.dir, ["rev-list", "--count", "HEAD"]).catch(() => ({ stdout: "0" }));
			commitCount = Number.parseInt(countRes.stdout.trim(), 10) || 0;
			const stRes = await runGit(git.dir, ["status", "--porcelain", "--", "*.md"]).catch(() => ({ stdout: "" }));
			dirty = stRes.stdout.trim() !== "";
		}
	} catch {
		gitAvailable = false;
	}

	return {
		budget: indexBudget,
		files,
		totalSecrets,
		git: { available: gitAvailable, commitCount, dirty }
	};
}

export async function readMemoryFile(workDir, name) {
	const { full } = await resolveSafeMemoryPath(workDir, name);
	if (!existsSync(full)) {
		throw Object.assign(new Error("memory file not found"), { status: 404 });
	}
	const text = await readFile(full, "utf8");
	const st = await lstat(full);
	const secrets = scanSecrets(text);
	const budget = name === "INDEX.md" ? computeMemoryBudget(text) : null;
	return {
		name,
		path: `memory/${name}`,
		text,
		hash: hashText(text),
		lines: text.length === 0 ? 0 : text.split(/\r?\n/).length,
		bytes: Buffer.byteLength(text, "utf8"),
		mtimeMs: Math.round(st.mtimeMs),
		budget,
		secrets
	};
}

export async function saveMemoryFile(workDir, { name, text, expectedHash = null, message = "", redact = true } = {}) {
	const { full } = await resolveSafeMemoryPath(workDir, name);
	if (typeof text !== "string") {
		throw Object.assign(new Error("text must be a string"), { status: 400 });
	}
	if (Buffer.byteLength(text, "utf8") > MAX_MEMORY_FILE_BYTES) {
		throw Object.assign(new Error(`file exceeds ${MAX_MEMORY_FILE_BYTES} bytes limit`), { status: 413 });
	}

	if (existsSync(full) && typeof expectedHash === "string" && expectedHash.length > 0) {
		const currentText = await readFile(full, "utf8");
		const currentHash = hashText(currentText);
		if (currentHash !== expectedHash) {
			return {
				ok: false,
				status: 409,
				conflict: true,
				error: "文件在你编辑期间被更新过，请先核对最新版本再保存。",
				currentText,
				currentHash
			};
		}
	}

	// 保存人工改动前，先把 Agent 之前的未提交改动单独拍快照，保证 diff 清晰
	await snapshotMemoryIfDirty(workDir, "auto: agent memory snapshot before edit").catch(() => {});

	const processed = redact === false
		? { text, redactedCount: 0, findings: [] }
		: redactSecrets(text);

	await atomicWriteFile0600(full, processed.text);

	const cleanMsg = typeof message === "string" && message.trim() !== ""
		? message.trim().slice(0, 120)
		: `edit(memory): update ${name}`;
	const snap = await snapshotMemoryIfDirty(workDir, cleanMsg).catch(() => ({ committed: false, commit: null }));

	return {
		ok: true,
		status: 200,
		name,
		path: `memory/${name}`,
		text: processed.text,
		hash: hashText(processed.text),
		redactedCount: processed.redactedCount,
		redactedFindings: processed.findings,
		budget: name === "INDEX.md" ? computeMemoryBudget(processed.text) : null,
		commit: snap.commit ?? null
	};
}

export async function getMemoryHistory(workDir, { name = null, limit = 25 } = {}) {
	if (name !== null && name !== "" && !validMemoryName(name)) {
		throw Object.assign(new Error("invalid memory file name"), { status: 400 });
	}
	const capped = Math.max(1, Math.min(100, Number.parseInt(String(limit), 10) || 25));
	await snapshotMemoryIfDirty(workDir, "auto: agent memory update").catch(() => {});
	const git = await ensureMemoryGit(workDir);
	if (!git.available) return { gitAvailable: false, commits: [] };

	const args = [
		"log",
		`-n`, String(capped),
		"--pretty=format:%H%x1f%h%x1f%aI%x1f%an%x1f%s"
	];
	if (name) args.push("--", name);
	let stdout = "";
	try {
		({ stdout } = await runGit(git.dir, args));
	} catch {
		return { gitAvailable: true, commits: [] };
	}
	const commits = stdout
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [hash, shortHash, date, author, message] = line.split("\x1f");
			return { hash, shortHash, date, author, message };
		});
	return { gitAvailable: true, commits };
}

export async function getMemoryDiff(workDir, { commit, name = null } = {}) {
	if (typeof commit !== "string" || !COMMIT_SHA_RE.test(commit)) {
		throw Object.assign(new Error("invalid commit sha"), { status: 400 });
	}
	if (name !== null && name !== "" && !validMemoryName(name)) {
		throw Object.assign(new Error("invalid memory file name"), { status: 400 });
	}
	const git = await ensureMemoryGit(workDir);
	if (!git.available) return { gitAvailable: false, diff: "" };

	const args = ["show", "--format=", "--unified=3", commit];
	if (name) args.push("--", name);
	const { stdout } = await runGit(git.dir, args);
	return { gitAvailable: true, commit, name, diff: stdout };
}

export async function rollbackMemoryFile(workDir, { name, commit } = {}) {
	const { full } = await resolveSafeMemoryPath(workDir, name);
	if (typeof commit !== "string" || !COMMIT_SHA_RE.test(commit)) {
		throw Object.assign(new Error("invalid commit sha"), { status: 400 });
	}
	const git = await ensureMemoryGit(workDir);
	if (!git.available) {
		throw Object.assign(new Error("git is not available on this host"), { status: 501 });
	}
	// 先保留当前未提交改动，回滚本身可再次回滚
	await snapshotMemoryIfDirty(workDir, "auto: snapshot before rollback").catch(() => {});

	let restored = "";
	try {
		({ stdout: restored } = await runGit(git.dir, ["show", `${commit}:${name}`]));
	} catch {
		throw Object.assign(new Error(`commit ${commit} does not contain ${name}`), { status: 404 });
	}

	await atomicWriteFile0600(full, restored);
	const shortSha = commit.slice(0, 7);
	const snap = await snapshotMemoryIfDirty(workDir, `revert(memory): restore ${name} to ${shortSha}`);
	return {
		ok: true,
		name,
		text: restored,
		hash: hashText(restored),
		budget: name === "INDEX.md" ? computeMemoryBudget(restored) : null,
		commit: snap.commit ?? null,
		restoredFrom: shortSha
	};
}

/**
 * 归档 INDEX.md 中超预算的旧条目到 memory/archive.md（先写 archive.md，再裁剪 INDEX.md）。
 * 规则：保留所有标题行、表头与分割线、以及末尾最新的条目；优先搬移带日期/删除线/已完成标记的较早条目。
 */
export async function archiveMemoryIndex(workDir, { targetLines = 160 } = {}) {
	const { full: indexPath } = await resolveSafeMemoryPath(workDir, "INDEX.md");
	const { full: archivePath } = await resolveSafeMemoryPath(workDir, "archive.md");
	if (!existsSync(indexPath)) {
		throw Object.assign(new Error("memory/INDEX.md not found"), { status: 404 });
	}
	await snapshotMemoryIfDirty(workDir, "auto: snapshot before archive").catch(() => {});

	const raw = await readFile(indexPath, "utf8");
	const lines = raw.split(/\r?\n/);
	const budgetBefore = computeMemoryBudget(raw);
	const cap = Math.max(40, Math.min(MEMORY_BUDGET_LINES - 10, Number(targetLines) || 160));
	if (lines.length <= cap && budgetBefore.level !== "over") {
		return { ok: true, movedCount: 0, budget: budgetBefore, text: raw, hash: hashText(raw) };
	}

	const isCandidate = (line) => {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) return false;
		if (/^\|[\s:-]+\|/.test(trimmed)) return false;
		if (/^\|.*(主题|文件|摘要|说明|日期|标题).*\|$/.test(trimmed)) return false;
		return /^[-*]\s+/.test(trimmed) || /^\|.+\|$/.test(trimmed);
	};

	const scoreCandidate = (line, idx) => {
		const trimmed = line.trim();
		const struck = /~~.+~~|\[x\]|已归档|已过时/i.test(trimmed) ? 0 : 1;
		const dated = /\b20\d{2}-\d{2}-\d{2}\b/.test(trimmed) ? 0 : 1;
		return struck * 100000 + dated * 10000 + idx;
	};

	const candidates = [];
	for (let i = 0; i < lines.length; i++) {
		if (isCandidate(lines[i])) candidates.push({ idx: i, score: scoreCandidate(lines[i], i) });
	}
	candidates.sort((a, b) => a.score - b.score);

	const needToMove = Math.max(1, lines.length - cap);
	const picked = new Set(candidates.slice(0, needToMove).map((c) => c.idx));
	if (picked.size === 0) {
		return { ok: true, movedCount: 0, budget: budgetBefore, text: raw, hash: hashText(raw) };
	}

	const movedLines = [];
	const keptLines = [];
	const today = new Date().toISOString().slice(0, 10);
	for (let i = 0; i < lines.length; i++) {
		if (picked.has(i)) movedLines.push(`${lines[i]} · archived ${today}`);
		else keptLines.push(lines[i]);
	}

	const existingArchive = existsSync(archivePath) ? await readFile(archivePath, "utf8") : "# 记忆归档（Archive）\n\n> 自动从 `INDEX.md` 移出的历史条目，仍可通过关键词检索查阅。\n";
	const nextArchive = `${existingArchive.replace(/\s*$/, "")}\n\n## ${today} 归档（${movedLines.length} 条）\n\n${movedLines.join("\n")}\n`;
	const nextIndex = `${keptLines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "")}\n`;

	// 先落盘 archive.md 再裁剪 INDEX.md，避免中途崩溃丢失条目
	await atomicWriteFile0600(archivePath, nextArchive);
	await atomicWriteFile0600(indexPath, nextIndex);
	const snap = await snapshotMemoryIfDirty(workDir, `chore(memory): archive ${movedLines.length} entries from INDEX.md`).catch(() => ({ commit: null }));

	return {
		ok: true,
		movedCount: movedLines.length,
		text: nextIndex,
		hash: hashText(nextIndex),
		budget: computeMemoryBudget(nextIndex),
		commit: snap.commit ?? null
	};
}
