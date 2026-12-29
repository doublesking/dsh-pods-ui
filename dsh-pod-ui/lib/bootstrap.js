/**
 * 宿主侧开箱初始化（幂等只种一次，绝不覆盖用户已有文件）与配套插件就绪探测。
 * 不读用户凭据，只检查目录/模板存在性与 profile 中是否安装了 dsh-email / dsh-auth-gate。
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { moduleSlugOf } from "./config.js";

const BUILTIN_SEED_SLUGS = new Set(["inbox", "todo", "ops", "surf", "radar"]);
const WORK_SUBDIRS = ["memory", ".agent-log", "review", ".scratch", ".trash", "out", "docs"];

export const DEFAULT_TEMPLATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates");

export function defaultDshHome(home, env = process.env) {
	const fromEnv = typeof env?.DSH_HOME === "string" && path.isAbsolute(env.DSH_HOME) ? env.DSH_HOME : null;
	if (fromEnv) return fromEnv.replace(/\/+$/, "") || "/";
	const base = typeof home === "string" && path.isAbsolute(home) ? home.replace(/\/+$/, "") : "/home/dsh";
	return path.join(base, ".dsh");
}

function profileFromArgv(argv) {
	if (!Array.isArray(argv)) return null;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--profile" && typeof argv[i + 1] === "string" && argv[i + 1] !== "") return argv[i + 1];
		if (typeof argv[i] === "string" && argv[i].startsWith("--profile=")) {
			const val = argv[i].slice("--profile=".length);
			if (val !== "") return val;
		}
	}
	return null;
}

/** 定位当前生效的 dsh profile 目录（兼容 npm/市场安装、pnpm link、hoisted profile）。 */
export function resolveProfileDir({ moduleUrl = import.meta.url, dshHome, argv = process.argv, env = process.env } = {}) {
	try {
		let cur = path.dirname(fileURLToPath(moduleUrl));
		while (cur && cur !== path.dirname(cur)) {
			if (path.basename(cur) === "node_modules") {
				const candidate = path.dirname(cur);
				if (existsSync(path.join(candidate, "cordis.patch.yml")) || existsSync(path.join(candidate, "package.json"))) {
					return candidate;
				}
			}
			cur = path.dirname(cur);
		}
	} catch {
		// ignore URL resolution failure
	}
	if (typeof dshHome === "string" && dshHome !== "") {
		const explicit = profileFromArgv(argv) || (typeof env?.DSH_PROFILE === "string" && env.DSH_PROFILE !== "" ? env.DSH_PROFILE : null);
		if (explicit) {
			const p = path.join(dshHome, "profiles", explicit);
			if (existsSync(p)) return p;
		}
		for (const fallback of ["web", "personal"]) {
			const p = path.join(dshHome, "profiles", fallback);
			if (existsSync(p)) return p;
		}
	}
	return null;
}

async function seedFileOnce(src, dst, mode = 0o644) {
	if (existsSync(dst)) return "skipped";
	await mkdir(path.dirname(dst), { recursive: true, mode: 0o750 });
	const content = await readFile(src);
	try {
		await writeFile(dst, content, { flag: "wx", mode });
		return "created";
	} catch (err) {
		if (err && err.code === "EEXIST") return "skipped";
		throw err;
	}
}

async function seedDirectoryOnce(srcDir, dstDir, result) {
	if (!existsSync(srcDir)) return;
	await mkdir(dstDir, { recursive: true, mode: 0o750 });
	const entries = await readdir(srcDir, { withFileTypes: true });
	for (const entry of entries) {
		const src = path.join(srcDir, entry.name);
		const dst = path.join(dstDir, entry.name);
		if (entry.isDirectory()) {
			await seedDirectoryOnce(src, dst, result);
		} else if (entry.isFile()) {
			const status = await seedFileOnce(src, dst);
			result[status].push(dst);
		}
	}
}

/**
 * 幂等初始化工作区、转存文件记忆系统、每日账本目录、全局回复风格与五大模块准则。
 * 严格遵循「只建缺失、绝不覆盖」原则，不影响已有生产配置与用户数据。
 */
export async function bootstrapPodWorkspace({
	workDir,
	dshHome,
	modules = [],
	templatesDir = DEFAULT_TEMPLATES_DIR,
	autoSeed = true
}) {
	const result = { created: [], skipped: [] };
	if (typeof workDir !== "string" || !path.isAbsolute(workDir)) return result;

	await mkdir(workDir, { recursive: true, mode: 0o750 });
	for (const sub of WORK_SUBDIRS) {
		await mkdir(path.join(workDir, sub), { recursive: true, mode: 0o750 });
	}
	for (const mod of modules) {
		if (typeof mod?.dir === "string" && path.isAbsolute(mod.dir)) {
			await mkdir(mod.dir, { recursive: true, mode: 0o750 });
		}
	}

	if (autoSeed === false || !existsSync(templatesDir)) return result;

	// 1. 全局回复风格、记忆系统与红线准则（$DSH_HOME/AGENTS.md，仅缺失时写入）
	if (typeof dshHome === "string" && path.isAbsolute(dshHome)) {
		const globalSrc = path.join(templatesDir, "global", "AGENTS.md");
		if (existsSync(globalSrc)) {
			const status = await seedFileOnce(globalSrc, path.join(dshHome, "AGENTS.md"));
			result[status].push(path.join(dshHome, "AGENTS.md"));
		}
	}

	// 2. 转存文件记忆系统骨架（~/work/memory/*）
	await seedDirectoryOnce(path.join(templatesDir, "memory"), path.join(workDir, "memory"), result);

	// 3. 默认内置模块准则与初始骨架（~/work/modules/<slug>/*）
	for (const mod of modules) {
		if (typeof mod?.dir !== "string" || !path.isAbsolute(mod.dir)) continue;
		const slug = moduleSlugOf(mod.dir, workDir) ?? (typeof mod.name === "string" ? mod.name.toLowerCase() : null);
		if (!slug || !BUILTIN_SEED_SLUGS.has(slug)) continue;
		await seedDirectoryOnce(path.join(templatesDir, "modules", slug), mod.dir, result);
		await mkdir(path.join(mod.dir, ".agent-log"), { recursive: true, mode: 0o750 });
		await mkdir(path.join(mod.dir, ".scratch"), { recursive: true, mode: 0o750 });
	}

	return result;
}

export function isPluginInstalled(profileDir, pluginName) {
	if (typeof profileDir !== "string" || profileDir === "" || typeof pluginName !== "string" || pluginName === "") return false;
	if (existsSync(path.join(profileDir, "node_modules", pluginName, "package.json"))) return true;
	const pkgPath = path.join(profileDir, "package.json");
	if (!existsSync(pkgPath)) return false;
	try {
		const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
		return Boolean(pkg?.dependencies?.[pluginName] || pkg?.optionalDependencies?.[pluginName]);
	} catch {
		return false;
	}
}

export const DEFAULT_COMPANION_NAME = "星铃";

const COMPANION_NAME_LINE_RE = /^\s*(?:[-*+]\s*)?(?:我的名字|助手名字|助手昵称|助手称呼|小搭档名字|伴侣名字|形象名字|AI\s*(?:名字|昵称|称呼)|叫我|Companion\s*Name|Assistant\s*Name|My\s*Name)\s*[:：]\s*(.+?)\s*$/i;
const COMPANION_NAME_PLACEHOLDER_RE = /^(?:待确认|待填写|未设置|默认|暂无|无|tbd|n\/a|none)$/i;

/** 从 memory/user.md 等文本中提取用户给助手起的名字（自动剥离括号备注与格式符号），缺省回退默认名。 */
export function extractCompanionName(markdown, fallback = DEFAULT_COMPANION_NAME) {
	if (typeof markdown !== "string" || markdown.trim() === "") return fallback;
	for (const line of markdown.split(/\r?\n/)) {
		const m = COMPANION_NAME_LINE_RE.exec(line);
		if (!m) continue;
		let raw = m[1]
			.replace(/[*_`~]/g, "")
			.replace(/[（(][^）)]*[）)]/g, "")
			.replace(/[「」『』“”"']/g, "")
			.split(/[，,；;。|/]/)[0]
			.trim();
		if (raw === "" || raw.length > 16 || COMPANION_NAME_PLACEHOLDER_RE.test(raw)) continue;
		return raw;
	}
	return fallback;
}

/** 返回只读开箱就绪状态与助手当前名字，供前端新手引导与顶部形象气泡实时展示。 */
export function inspectSetupStatus({ workDir, dshHome, profileDir, modules = [] }) {
	const memoryReady = typeof workDir === "string" && existsSync(path.join(workDir, "memory", "INDEX.md"));
	const ledgerReady = typeof workDir === "string" && existsSync(path.join(workDir, ".agent-log"));
	const rulesReady = typeof dshHome === "string" && existsSync(path.join(dshHome, "AGENTS.md"));
	const seededModules = (modules ?? []).filter((m) => {
		if (typeof m?.dir !== "string") return false;
		const slug = moduleSlugOf(m.dir, workDir) ?? m.name?.toLowerCase();
		return BUILTIN_SEED_SLUGS.has(slug);
	});
	const modulesReady = seededModules.length > 0 && seededModules.every((m) => existsSync(path.join(m.dir, "AGENTS.md")));

	let onboardingResetEpoch = null;
	let companionName = DEFAULT_COMPANION_NAME;
	if (typeof workDir === "string") {
		const resetPath = path.join(workDir, ".pod-onboarding-reset");
		if (existsSync(resetPath)) {
			try {
				const raw = readFileSync(resetPath, "utf8").trim();
				if (raw !== "") onboardingResetEpoch = raw;
			} catch {
				onboardingResetEpoch = null;
			}
		}
		for (const rel of ["user.md", "INDEX.md"]) {
			const filePath = path.join(workDir, "memory", rel);
			if (!existsSync(filePath)) continue;
			try {
				const parsed = extractCompanionName(readFileSync(filePath, "utf8"), "");
				if (parsed !== "") {
					companionName = parsed;
					break;
				}
			} catch {
				// ignore unreadable memory file
			}
		}
	}

	return {
		memoryReady,
		ledgerReady,
		rulesReady,
		modulesReady,
		onboardingResetEpoch,
		companionName,
		plugins: {
			email: {
				name: "dsh-email",
				installed: isPluginInstalled(profileDir, "dsh-email"),
				requiredFor: "Inbox"
			},
			authGate: {
				name: "dsh-auth-gate",
				installed: isPluginInstalled(profileDir, "dsh-auth-gate"),
				requiredFor: "公网登录保护"
			}
		}
	};
}
