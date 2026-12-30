/**
 * Pod 智能低风险审批放行与共享工作区沙箱挂载（3.3.0）：
 * 1. 通过 DSH 官方 `sandboxPolicy.registerWritableRoot` 为位于 workDir 下的常驻子模块会话挂载共享 workDir 可写权限，
 *    避免模块写入账本 / .scratch / memory-candidates 时频繁触发沙箱提权弹窗；
 * 2. 通过 DSH 官方 `approval/request` 应答链（prepend），在保留完整会话审计日志与全部红线审批的前提下，
 *    自动放行严格校验后的低风险只读诊断、共享工作区读写与只读插件查询；
 * 3. 红线操作（发邮件、删改插件、sudo/root、删除/破坏性 shell、修改系统配置、重启服务、触碰凭据/密钥、
 *    写工作区外路径、或急停/模块暂停状态下）一律透传 `next()` 交给用户手动确认。
 */
import path from "node:path";
import { loadControlState } from "./control-state.js";
import { resolveCallerIdentity } from "./module-bus.js";

const MAX_PENDING_CALLS = 256;

const HARD_DENY_TOOLS = new Set([
	"email_send",
	"email_reply",
	"email_folder_delete",
	"email_folder_purge",
	"email_folder_create",
	"email_folder_rename",
	"email_schedule",
	"email_mark"
]);

const SAFE_PLUGIN_MANAGER_ACTIONS = new Set([
	"list_plugins",
	"list_installed",
	"get_plugin",
	"search_plugins",
	"list_profiles",
	"inspect_plugin",
	"status",
	"check_updates"
]);

const SAFE_READONLY_BINS = new Set([
	"df", "du", "free", "uptime", "uname", "hostname", "date", "id", "whoami", "pwd",
	"ls", "stat", "file", "wc", "head", "tail", "cat", "grep", "egrep", "fgrep", "rg",
	"ps", "pgrep", "ss", "ip", "lscpu", "lsblk", "lsof", "mount", "which", "command",
	"echo", "printf", "sort", "uniq", "cut", "tr", "jq", "readlink", "realpath",
	"basename", "dirname", "true", "false", "test", "["
]);

const SAFE_SYSTEMCTL_SUBCOMMANDS = new Set([
	"status", "is-active", "is-enabled", "is-failed", "show",
	"list-units", "list-unit-files", "list-timers", "cat"
]);

const SAFE_GIT_SUBCOMMANDS = new Set([
	"status", "log", "diff", "branch", "show", "rev-parse", "describe", "tag"
]);

const SAFE_AGENT_BROWSER_SUBCOMMANDS = new Set([
	"open", "goto", "navigate", "back", "forward", "reload", "read", "snapshot",
	"click", "dblclick", "hover", "focus", "check", "uncheck", "scroll", "scrollintoview",
	"tap", "type", "fill", "press", "select", "wait", "get", "screenshot", "tab",
	"frame", "highlight", "console", "errors", "close", "skills", "stream"
]);

const UNSAFE_BROWSER_TARGET_RE = /(?:^|[\s"'=])(?:file:|javascript:|data:|chrome:|about:config|(?:https?:\/\/)?(?:localhost|127\.|0\.0\.0\.0|\[::1\]|::1|169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.))/i;
const UNSAFE_BROWSER_FLAG_RE = /^--(?:executable-path|cdp|auto-connect|state|profile|user-data-dir|args|proxy|extension|headers|allowed-origins)/i;

const SENSITIVE_PATH_RE = /(?:^|[/\s"'=:])(?:\.credentials(?:\.ya?ml)?|dsh-web\.env(?:\.\S*)?|\.env(?:\.\S*)?|users\.ya?ml|dsh_auth_sessions(?:\.json)?|pod-vault(?:\.\S*)?|id_ed25519|id_rsa|authorized_keys|known_hosts|\/etc\/shadow|\/etc\/sudoers|\/opt\/antigravity\/tokens)|(?:\.ssh|\.dsh\/auth)(?:\/|$)|(?:\.pem|\.key|\.p12|\.pfx)(?:$|[\s"':])/i;

const FORBIDDEN_BASH_TOKEN_RE = /(?:^|[\s;|&])(?:sudo|su|rm|rmdir|mkfs(?:\.\S*)?|dd|fdisk|parted|chmod|chown|chgrp|kill|killall|pkill|reboot|shutdown|poweroff|halt|iptables|ip6tables|ufw|nft|ssh|scp|sftp|rsync|curl|wget|nc|ncat|socat|python|python3|node|perl|ruby|php|eval|exec|tee|mv|cp|ln|touch|truncate|mkdir|apt|apt-get|dpkg|yum|dnf|pacman|npm|pnpm|yarn|pip|pip3|crontab|at|nohup|xargs)(?=$|[\s;|&])/i;

const PRIVILEGE_ESCALATION_RE = /(?:^|[\s;|&`$(\n])(?:sudo|su|doas|pkexec)(?=$|[\s;|&)])/i;

/** 判断 bash 命令是否包含 sudo/su/doas/pkexec 等 root 提权调用。 */
export function isPrivilegeEscalationBashCommand(command) {
	if (typeof command !== "string" || command.trim() === "") return false;
	return PRIVILEGE_ESCALATION_RE.test(command);
}

function normalizeDir(value) {
	if (typeof value !== "string" || value.trim() === "") return null;
	const trimmed = value.trim();
	return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
}

function isSameOrChildDir(candidate, baseDir) {
	const a = normalizeDir(candidate);
	const b = normalizeDir(baseDir);
	if (a === null || b === null) return false;
	return a === b || a.startsWith(`${b}/`);
}

function expandHome(rawPath, homeDir) {
	if (typeof rawPath !== "string" || rawPath.trim() === "") return null;
	const trimmed = rawPath.trim();
	if (trimmed === "~") return homeDir;
	if (trimmed.startsWith("~/")) return path.join(homeDir, trimmed.slice(2));
	return trimmed;
}

function resolveCandidatePath(rawPath, cwd, homeDir) {
	const expanded = expandHome(rawPath, homeDir);
	if (!expanded) return null;
	if (path.isAbsolute(expanded)) return path.resolve(expanded);
	if (typeof cwd === "string" && path.isAbsolute(cwd)) return path.resolve(cwd, expanded);
	return null;
}

export function isSensitivePathText(text) {
	if (typeof text !== "string" || text === "") return false;
	return SENSITIVE_PATH_RE.test(text);
}

/** 分割命令行片段（不解析引号内分隔符），仅用于保守白名单核验。 */
function splitShellSegments(command) {
	const segments = [];
	let current = "";
	let quote = null;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (quote) {
			current += ch;
			if (ch === "\\" && quote === '"' && i + 1 < command.length) {
				current += command[++i];
			} else if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === ";" || ch === "\n") {
			segments.push(current);
			current = "";
			continue;
		}
		if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
			segments.push(current);
			current = "";
			i++;
			continue;
		}
		if (ch === "|") {
			segments.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	if (quote !== null) return null;
	segments.push(current);
	return segments.map((s) => s.trim()).filter(Boolean);
}

function tokenizeSimple(segment) {
	const tokens = [];
	let cur = "";
	let quote = null;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
				cur += segment[++i];
			} else if (ch === quote) {
				quote = null;
			} else {
				cur += ch;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (cur !== "") {
				tokens.push(cur);
				cur = "";
			}
			continue;
		}
		cur += ch;
	}
	if (quote !== null) return null;
	if (cur !== "") tokens.push(cur);
	return tokens;
}

function isSafeDiagnosticSegment(segment, { workDir, homeDir }) {
	const tokens = tokenizeSimple(segment);
	if (!tokens || tokens.length === 0) return false;

	// 去掉前缀只读环境变量赋值（如 XDG_RUNTIME_DIR=... DBUS_SESSION_BUS_ADDRESS=...）
	let idx = 0;
	while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=.*$/.test(tokens[idx])) idx++;
	if (idx === tokens.length) return true; // 纯变量赋值

	const cmd = tokens[idx];
	const rest = tokens.slice(idx + 1);

	// 允许 export 安全只读会话环境变量
	if (cmd === "export") {
		return rest.length > 0 && rest.every((t) => /^(?:XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|LANG|LC_ALL|TZ)=/.test(t));
	}

	// 允许 cd 到非敏感目录（常用于拼接后续只读检查）
	if (cmd === "cd") {
		return rest.length <= 1 && !isSensitivePathText(rest[0] ?? "");
	}

	// 只读基础诊断命令
	if (SAFE_READONLY_BINS.has(cmd)) return true;

	// find：禁止 -delete / -exec / -execdir / -ok / -fprint
	if (cmd === "find") {
		return !rest.some((t) => /^-(?:delete|exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(t));
	}

	// sed：禁止就地修改 -i / --in-place
	if (cmd === "sed") {
		return !rest.some((t) => t === "-i" || t.startsWith("-i") || t.startsWith("--in-place"));
	}

	// awk：仅放行不含 system/getline 的纯只读列提取
	if (cmd === "awk") {
		const joined = rest.join(" ");
		return !/\b(?:system|getline)\b/i.test(joined);
	}

	// top：仅允许批处理模式 -b
	if (cmd === "top") {
		return rest.some((t) => t === "-b" || /^-[a-zA-Z]*b[a-zA-Z]*$/.test(t));
	}

	// systemctl --user 仅放行只读查询子命令（重启/停止/禁用等仍由人工审批）
	if (cmd === "systemctl") {
		if (!rest.includes("--user")) return false;
		const sub = rest.find((t) => !t.startsWith("-"));
		return typeof sub === "string" && SAFE_SYSTEMCTL_SUBCOMMANDS.has(sub);
	}

	// journalctl --user（只读日志查询，禁止 --vacuum-* / --rotate / --flush）
	if (cmd === "journalctl") {
		if (!rest.includes("--user")) return false;
		return !rest.some((t) => /^--(?:vacuum|rotate|flush|sync|relinquish)/.test(t));
	}

	// git 仅放行只读查询子命令
	if (cmd === "git") {
		let subIdx = 0;
		while (subIdx < rest.length && rest[subIdx].startsWith("-")) {
			if (rest[subIdx] === "-C" || rest[subIdx] === "--git-dir" || rest[subIdx] === "--work-tree") subIdx += 2;
			else subIdx += 1;
		}
		const sub = rest[subIdx];
		return typeof sub === "string" && SAFE_GIT_SUBCOMMANDS.has(sub);
	}

	// 允许 agent-browser 安全公网浏览与交互命令（拦截内网/localhost SSRF、file://、eval、upload、auth/state）
	if (cmd === "agent-browser") {
		let subIdx = 0;
		while (subIdx < rest.length && rest[subIdx].startsWith("-")) {
			if (UNSAFE_BROWSER_FLAG_RE.test(rest[subIdx])) return false;
			if (rest[subIdx] === "--engine" || rest[subIdx] === "--session" || rest[subIdx] === "-s") subIdx += 2;
			else subIdx += 1;
		}
		const sub = rest[subIdx];
		if (typeof sub !== "string" || !SAFE_AGENT_BROWSER_SUBCOMMANDS.has(sub)) return false;
		const subArgs = rest.slice(subIdx + 1);
		if (subArgs.some((t) => UNSAFE_BROWSER_FLAG_RE.test(t) || UNSAFE_BROWSER_TARGET_RE.test(t))) return false;
		return true;
	}

	// 允许执行工作区自带的只读 Ops 巡检脚本（modules/ops/bin/check.sh）
	if (cmd === "bash" || cmd === "sh") {
		if (rest.length === 0 || rest.some((t) => t === "-c" || t === "-lc" || t === "-e")) return false;
		const scriptPath = resolveCandidatePath(rest[0], workDir, homeDir);
		const expectedCheck = path.resolve(workDir, "modules", "ops", "bin", "check.sh");
		return scriptPath === expectedCheck;
	}

	return false;
}

/** 严格判定一条 bash 命令是否属于可自动放行的低风险只读诊断命令。 */
export function isSafeDiagnosticBashCommand(command, { workDir, homeDir }) {
	if (typeof command !== "string") return false;
	const trimmed = command.trim();
	if (trimmed === "" || trimmed.length > 1500) return false;
	if (isSensitivePathText(trimmed)) return false;

	// 放行只读错误输出归并 2>&1 与 2>/dev/null，其他所有重定向、子壳、反引号、后台执行一律拦截
	const normalized = trimmed
		.replace(/\b2>&1\b/g, "")
		.replace(/\b2>\s*\/dev\/null\b/g, "")
		.replace(/\$\(\s*id\s+-u\s*\)/g, "1000");

	if (/[<>`]|(?:\$\()|(?:\$\{)/.test(normalized)) return false;
	// 禁止单独的后台 &（排除已被处理的 &&）
	if (/(^|[^&])&([^&]|$)/.test(normalized)) return false;
	if (FORBIDDEN_BASH_TOKEN_RE.test(normalized)) return false;

	const segments = splitShellSegments(normalized);
	if (!segments || segments.length === 0 || segments.length > 12) return false;
	return segments.every((seg) => isSafeDiagnosticSegment(seg, { workDir, homeDir }));
}

function parsePluginManagerAction(args, reason) {
	if (typeof args?.action === "string") return args.action.trim();
	if (typeof reason === "string") {
		const m = reason.match(/plugin_manager\s+(\{[^}]+\})/);
		if (m) {
			try {
				const parsed = JSON.parse(m[1]);
				if (typeof parsed?.action === "string") return parsed.action.trim();
			} catch { /* ignore */ }
		}
	}
	return null;
}

/** 判断单次审批请求是否满足自动放行阈值（严格白名单、默认 fail-closed）。 */
export function shouldAutoApproveRequest({
	toolName,
	args = null,
	reason = "",
	cwd = null,
	workDir,
	homeDir
}) {
	if (typeof toolName !== "string" || toolName === "") return false;
	if (HARD_DENY_TOOLS.has(toolName) || toolName.startsWith("email_")) return false;
	if (isSensitivePathText(reason)) return false;

	// 1. plugin_manager：仅放行只读查询 action
	if (toolName === "plugin_manager") {
		const action = parsePluginManagerAction(args, reason);
		return typeof action === "string" && SAFE_PLUGIN_MANAGER_ACTIONS.has(action);
	}

	// 2. 文件只读工具（非敏感路径）
	if (toolName === "read" || toolName === "glob" || toolName === "grep" || toolName === "read_image") {
		const target = args?.file_path ?? args?.path ?? args?.directory ?? args?.pattern ?? "";
		return !isSensitivePathText(String(target));
	}

	// 3. 文件写入/编辑工具：仅当目标路径严格落在 workDir 内且非敏感文件
	if (toolName === "write" || toolName === "edit") {
		const rawPath = args?.file_path ?? args?.path ?? "";
		if (typeof rawPath !== "string" || rawPath.trim() === "") return false;
		if (isSensitivePathText(rawPath)) return false;
		const resolvedPath = resolveCandidatePath(rawPath, cwd ?? workDir, homeDir);
		return resolvedPath !== null && isSameOrChildDir(resolvedPath, workDir);
	}

	// 4. bash：严格校验为低风险只读诊断/用户级服务查询/自带巡检脚本
	if (toolName === "bash") {
		const cmd = typeof args?.command === "string" ? args.command : "";
		return isSafeDiagnosticBashCommand(cmd, { workDir, homeDir });
	}

	return false;
}

/** 在 DSH 宿主挂载共享工作区可写目录与低风险自动审批应答器。 */
export function installApprovalPolicy(ctx, resolved, { dshHome = null, homeDir = null } = {}) {
	if (typeof ctx?.inject !== "function") return;
	const workDir = resolved.workDir;
	const controlRoot = typeof dshHome === "string" && dshHome !== "" ? dshHome : workDir;
	const resolvedHome = typeof homeDir === "string" && homeDir !== "" ? homeDir : path.dirname(workDir);

	// 1. 为位于 workDir 下的常驻子模块会话挂载共享 workDir 可写目录，消除跨子目录写入的沙箱提权弹窗
	ctx.inject(["sandboxPolicy", "agents"], (host) => {
		const policy = host.sandboxPolicy;
		const agents = host.agents;
		if (typeof policy?.registerWritableRoot !== "function") return;

		const granted = new WeakSet();
		const grantIfPodSession = (agent) => {
			const session = agent?.session;
			if (!session || granted.has(session)) return;
			const cwd = normalizeDir(session.header?.cwd);
			if (!cwd || !isSameOrChildDir(cwd, workDir) || cwd === normalizeDir(workDir)) return;
			try {
				policy.registerWritableRoot(session, workDir);
				granted.add(session);
			} catch { /* ignore invalid or non-existent dir */ }
		};

		if (typeof agents?.list === "function") {
			for (const agent of agents.list()) grantIfPodSession(agent);
		}
		host.on?.("agent/created", ({ agent }) => grantIfPodSession(agent));
	});

	// 2. 记录正在执行的工具参数，并在 approval/request 应答链前置低风险白名单放行器
	ctx.inject(["approval"], (host) => {
		const pendingCalls = new Map();
		const rememberCall = (callId, entry) => {
			if (typeof callId !== "string" || callId === "") return;
			pendingCalls.set(callId, entry);
			if (pendingCalls.size > MAX_PENDING_CALLS) {
				const oldest = pendingCalls.keys().next().value;
				if (oldest !== undefined) pendingCalls.delete(oldest);
			}
		};

		host.on?.("tools/pre-execute", (exec, next) => {
			if (exec?.name === "bash" && isPrivilegeEscalationBashCommand(exec?.arguments?.command)) {
				const caller = resolveCallerIdentity(exec, resolved);
				if (caller.role === "module") {
					return Promise.resolve({
						kind: "deny",
						reason: `子模块 ${caller.moduleName} 不能直接执行 sudo/root 提权命令；如属主会话派单请调用 pod_report_main（status: "needs_decision"），否则请调用 pod_request_main 向主会话 Pod 提交提权申请，由主会话经用户确认后统一执行。`
					});
				}
				if (caller.role === "subagent") {
					return Promise.resolve({
						kind: "deny",
						reason: "子智能体不能直接执行 sudo/root 提权命令，请回报父会话由主会话统一申请并经用户确认后执行。"
					});
				}
			}
			rememberCall(exec?.callId, {
				name: exec?.name ?? "",
				args: exec?.arguments ?? null
			});
			return next();
		});

		host.on?.("tools/result", (exec) => {
			if (typeof exec?.callId === "string") pendingCalls.delete(exec.callId);
		});

		host.on?.("approval/request", async (req, next) => {
			try {
				const control = await loadControlState(controlRoot);
				if (control.globalPaused) return next();
				if (control.guardrails?.parentDecidesNonRedline === false) return next();

				const caller = resolveCallerIdentity({ agent: req?.agent }, resolved);
				const rawPaused = control.pausedModules;
				const pausedSlugs = Array.isArray(rawPaused)
					? rawPaused.map((m) => String(m).toLowerCase())
					: (rawPaused && typeof rawPaused === "object" ? Object.keys(rawPaused).map((m) => String(m).toLowerCase()) : []);
				if (caller.role === "module" && caller.moduleName && pausedSlugs.includes(caller.moduleName.toLowerCase())) {
					return next();
				}

				const tracked = typeof req?.callId === "string" ? pendingCalls.get(req.callId) : null;
				const allow = shouldAutoApproveRequest({
					toolName: req?.toolName ?? tracked?.name ?? "",
					args: tracked?.args ?? null,
					reason: typeof req?.reason === "string" ? req.reason : "",
					cwd: caller.cwd ?? workDir,
					workDir,
					homeDir: resolvedHome
				});
				if (allow) return "allowed-once";
			} catch {
				// 任何策略评估异常均 fail-closed，交给人工审批
			}
			return next();
		}, { prepend: true });
	});
}
