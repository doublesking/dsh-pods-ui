// Pod 配置：服务端半侧读 cordis 行配置算出结果，经 GET /api/dsh-pod-ui/config 交给浏览器半侧；构建时同一份代码内嵌进 lib/client.js。
// 不依赖 node:*，浏览器也能跑。
export const POD_CONFIG_ROUTE = "/api/dsh-pod-ui/config";
export const POD_ENSURE_DIR_ROUTE = "/api/dsh-pod-ui/ensure-dir";
export const POD_SETUP_STATUS_ROUTE = "/api/dsh-pod-ui/setup-status";
export const POD_MEMORY_OVERVIEW_ROUTE = "/api/dsh-pod-ui/memory/overview";
export const POD_MEMORY_FILE_ROUTE = "/api/dsh-pod-ui/memory/file";
export const POD_MEMORY_SAVE_ROUTE = "/api/dsh-pod-ui/memory/save";
export const POD_MEMORY_HISTORY_ROUTE = "/api/dsh-pod-ui/memory/history";
export const POD_MEMORY_DIFF_ROUTE = "/api/dsh-pod-ui/memory/diff";
export const POD_MEMORY_ROLLBACK_ROUTE = "/api/dsh-pod-ui/memory/rollback";
export const POD_MEMORY_ARCHIVE_ROUTE = "/api/dsh-pod-ui/memory/archive";
export const POD_SENTINEL_ROUTE = "/api/dsh-pod-ui/sentinel";
export const POD_PRESETS_LIST_ROUTE = "/api/dsh-pod-ui/presets/list";
export const POD_PRESETS_EXPORT_ROUTE = "/api/dsh-pod-ui/presets/export";
export const POD_PRESETS_IMPORT_ROUTE = "/api/dsh-pod-ui/presets/import";
export const POD_BRIDGE_STATUS_ROUTE = "/api/dsh-pod-ui/bridge/status";
export const POD_BRIDGE_CONFIG_ROUTE = "/api/dsh-pod-ui/bridge/config";
export const POD_BRIDGE_TEST_ROUTE = "/api/dsh-pod-ui/bridge/test";
export const POD_BRIDGE_NOTIFY_ROUTE = "/api/dsh-pod-ui/bridge/notify";
export const POD_CONTROL_STATE_ROUTE = "/api/dsh-pod-ui/control/state";
export const POD_CONTROL_PAUSE_ROUTE = "/api/dsh-pod-ui/control/pause";
export const POD_CONTROL_GUARDRAILS_ROUTE = "/api/dsh-pod-ui/control/guardrails";
export const POD_SECRETS_LIST_ROUTE = "/api/dsh-pod-ui/secrets/list";
export const POD_SECRETS_SET_ROUTE = "/api/dsh-pod-ui/secrets/set";
export const POD_SECRETS_REVOKE_ROUTE = "/api/dsh-pod-ui/secrets/revoke";
export const POD_SECRETS_REQUEST_ROUTE = "/api/dsh-pod-ui/secrets/request";
export const POD_SECRETS_DISMISS_ROUTE = "/api/dsh-pod-ui/secrets/dismiss";
export const POD_SECRETS_HTTP_ROUTE = "/api/dsh-pod-ui/secrets/http";
export const POD_MODULE_TASKS_ROUTE = "/api/dsh-pod-ui/module-tasks";
export const POD_BROWSER_STATUS_ROUTE = "/api/dsh-pod-ui/browser/status";
export const POD_BROWSER_EXEC_ROUTE = "/api/dsh-pod-ui/browser/exec";
export const POD_MODULE_NAME_MAX = 6;
export const POD_MODULE_LIMIT = 12;
export const POD_FALLBACK_HOME = "/home/dsh";
export const POD_MAIN_TITLE = "Pod";

// 内置模块：英文身份名 + 中文说明；dir 相对 workDir（null 表示在主目录开会话）。
export const POD_DEFAULT_MODULES = Object.freeze([
	Object.freeze({ name: "Inbox", desc: "邮件管家", dir: "modules/inbox" }),
	Object.freeze({ name: "Todo", desc: "待办事项", dir: "modules/todo" }),
	Object.freeze({ name: "Ops", desc: "系统运维", dir: "modules/ops" }),
	Object.freeze({ name: "Surf", desc: "浏览器", dir: "modules/surf" }),
	Object.freeze({ name: "Radar", desc: "AI 热点", dir: "modules/radar" })
]);

/** 不默认显示、但可以在 modules 里按名字点名加回来的内置模块。 */
export const POD_OPTIONAL_MODULES = Object.freeze([
	Object.freeze({ name: "NAS", desc: "NAS 助手", dir: "modules/nas" }),
	Object.freeze({ name: "Cinema", desc: "影视推荐", dir: null })
]);

const trimSlash = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
const isAbsolute = (value) => typeof value === "string" && value.startsWith("/") && !value.split("/").includes("..");

function resolveDir(dir, workDir) {
	if (dir == null || dir === "") return null;
	if (typeof dir !== "string") return null;
	if (dir.startsWith("/")) return isAbsolute(dir) ? trimSlash(dir) : null;
	const rel = dir.replace(/^\.\/+/, "");
	if (rel.split("/").includes("..")) return null;
	return trimSlash(`${workDir}/${rel}`);
}

function resolveModules(list, workDir) {
	const source = Array.isArray(list) ? list : POD_DEFAULT_MODULES;
	const seen = new Set();
	const out = [];
	for (const raw of source) {
		const entry = typeof raw === "string" ? [...POD_DEFAULT_MODULES, ...POD_OPTIONAL_MODULES].find((m) => m.name === raw) ?? { name: raw } : raw;
		const name = typeof entry?.name === "string" ? entry.name.trim() : "";
		if (name === "" || name === POD_MAIN_TITLE || [...name].length > POD_MODULE_NAME_MAX || seen.has(name)) continue;
		seen.add(name);
		const desc = typeof entry.desc === "string" && entry.desc.trim() !== "" ? entry.desc.trim() : null;
		out.push({ name, desc, dir: resolveDir(entry.dir, workDir) });
		if (out.length >= POD_MODULE_LIMIT) break;
	}
	return out;
}

function resolveBoards(value) {
	if (value === false) return { gemini: false, muse: false };
	if (value === true) return { gemini: true, muse: true };
	if (value == null || typeof value !== "object") return { gemini: false, muse: false };
	return { gemini: value.gemini === true, muse: value.muse === true };
}

function resolveBrowserUrl(value) {
	if (typeof value !== "string") return "";
	const trimmed = value.trim();
	if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) return "";
	return trimmed.replace(/\/+$/, "");
}

function resolveBrowserPort(value) {
	const n = Number.parseInt(String(value ?? ""), 10);
	return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 4848;
}

/**
 * 把行配置补全成浏览器要的形状。
 * config: { workDir?: string, modules?: Array<string | {name, desc?, dir?}>, externalBoards?: boolean | {gemini?, muse?}, browserUrl?: string, browserDashboardPort?: number }
 */
export function resolvePodConfig(config, home) {
	const cfg = config != null && typeof config === "object" ? config : {};
	const base = isAbsolute(home) ? trimSlash(home) : POD_FALLBACK_HOME;
	const workDir = isAbsolute(cfg.workDir) ? trimSlash(cfg.workDir) : `${base === "/" ? "" : base}/work`;
	return {
		workDir,
		modules: resolveModules(cfg.modules, workDir),
		externalBoards: resolveBoards(cfg.externalBoards),
		browserUrl: resolveBrowserUrl(cfg.browserUrl),
		browserDashboardPort: resolveBrowserPort(cfg.browserDashboardPort)
	};
}

/** cwd 落在哪个模块目录下（取 workDir/modules/<x> 的 x），不在则 null。 */
export function moduleSlugOf(cwd, workDir) {
	if (typeof cwd !== "string" || typeof workDir !== "string") return null;
	const prefix = `${workDir}/modules/`;
	if (!cwd.startsWith(prefix)) return null;
	const slug = cwd.slice(prefix.length).split("/")[0];
	return slug === "" ? null : slug;
}

/** 允许宿主替浏览器建的目录：工作目录和各模块目录（首次打开模块时目录可能还不存在）。 */
export function ensurableDirs(resolved) {
	const dirs = [resolved?.workDir, ...(resolved?.modules ?? []).map((m) => m.dir)];
	return [...new Set(dirs.filter((dir) => typeof dir === "string" && isAbsolute(dir)))];
}
