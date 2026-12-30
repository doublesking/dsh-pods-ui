/**
 * 主会话 ↔ 常驻子模块跨会话派单与回执总线（单跳闭环，磁盘持久化）：
 * - pod_dispatch_module：仅允许主会话（Pod）调用，检查急停护栏后唤醒目标常驻模块会话（缺失时自动创建并置顶）并投递任务单；
 * - pod_report_main：供子模块交卷，防重复回传，更新任务单状态并自动唤醒主会话汇总给用户；
 * - pod_list_module_tasks：只读查询近期跨模块任务单与状态（便于主会话或模块断点续查）。
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { POD_MAIN_TITLE } from "./config.js";
import { loadControlState } from "./control-state.js";

export const MODULE_TASKS_REL_PATH = path.join(".pod-tasks", "tasks.json");
export const MODULE_TASK_REPORT_STATUSES = Object.freeze(["completed", "blocked", "needs_decision", "failed"]);
export const MODULE_TASK_MAX_RECORDS = 200;

const TOOL_TIMEOUT_MS = 30_000;
const STATUS_LABELS = Object.freeze({
	queued: "已派发",
	completed: "已完成",
	blocked: "阻塞",
	needs_decision: "需用户拍板",
	failed: "失败"
});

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

function shortText(value, maxLen) {
	if (typeof value !== "string") return "";
	const clean = value.trim();
	if (clean.length <= maxLen) return clean;
	return `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function taskStorePath(workDir) {
	return path.join(workDir, MODULE_TASKS_REL_PATH);
}

/** 读取磁盘持久化任务单列表（按 updatedAt 倒序）。 */
export async function loadModuleTasks(workDir) {
	if (typeof workDir !== "string" || workDir === "") return [];
	const filePath = taskStorePath(workDir);
	if (!existsSync(filePath)) return [];
	try {
		const raw = JSON.parse(await readFile(filePath, "utf8"));
		if (!Array.isArray(raw?.tasks)) return [];
		return raw.tasks.filter((item) => item && typeof item === "object" && typeof item.taskId === "string");
	} catch {
		return [];
	}
}

/** 原子写入任务单（0600 权限，保留最近 MODULE_TASK_MAX_RECORDS 条）。 */
export async function saveModuleTasks(workDir, tasks) {
	if (typeof workDir !== "string" || workDir === "") return [];
	const filePath = taskStorePath(workDir);
	const dir = path.dirname(filePath);
	await mkdir(dir, { recursive: true, mode: 0o750 });
	const trimmed = [...tasks]
		.sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0))
		.slice(0, MODULE_TASK_MAX_RECORDS);
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(tmp, `${JSON.stringify({ version: 1, tasks: trimmed }, null, 2)}\n`, { mode: 0o600 });
	await rename(tmp, filePath);
	return trimmed;
}

/** 解析当前工具调用者的身份（主会话 / 指定子模块 / 子智能体）。 */
export function resolveCallerIdentity(exec, resolved) {
	const session = exec?.agent?.session;
	const sessionId = typeof session?.id === "string" && session.id !== "" ? session.id : null;
	const header = session?.header ?? {};
	const cwd = normalizeDir(header.cwd);
	const origin = typeof header.origin === "string" ? header.origin : null;
	if (origin === "subagent") {
		return { sessionId, cwd, origin, role: "subagent", moduleName: null };
	}
	const modules = Array.isArray(resolved?.modules) ? resolved.modules : [];
	// 优先匹配更具体的模块目录（长路径在前）
	const matched = [...modules]
		.filter((m) => typeof m?.dir === "string" && m.dir !== "")
		.sort((a, b) => b.dir.length - a.dir.length)
		.find((m) => isSameOrChildDir(cwd, m.dir));
	if (matched) {
		return { sessionId, cwd, origin, role: "module", moduleName: matched.name };
	}
	return { sessionId, cwd, origin, role: "main", moduleName: null };
}

/** 按英文名或中文说明查找目标模块配置。 */
export function findTargetModule(resolved, query) {
	if (typeof query !== "string" || query.trim() === "") return null;
	const needle = query.trim().toLowerCase();
	const modules = Array.isArray(resolved?.modules) ? resolved.modules : [];
	return modules.find((m) => m.name.toLowerCase() === needle)
		?? modules.find((m) => typeof m.desc === "string" && m.desc.toLowerCase() === needle)
		?? null;
}

function titleOfSummary(summary) {
	const projected = summary?.projections?.values?.title;
	const raw = typeof projected === "string" ? projected : (summary?.displayTitle ?? summary?.title ?? "");
	return String(raw).trim();
}

/** 在宿主会话列表里挑出目标常驻会话（优先置顶、排除归档与子智能体）。 */
export function pickExistingSession(items, { targetDir, targetName, pinnedIds = [], archivedIds = [], excludeSessionId = null }) {
	const pinned = new Set(pinnedIds.map(String));
	const archived = new Set(archivedIds.map(String));
	const normDir = normalizeDir(targetDir);
	const normName = typeof targetName === "string" ? targetName.trim().toLowerCase() : "";

	const candidates = (Array.isArray(items) ? items : []).filter((item) => {
		const id = item?.sessionId ?? item?.id;
		if (typeof id !== "string" || id === "") return false;
		if (excludeSessionId && id === excludeSessionId) return false;
		if (item.origin === "subagent" || archived.has(id)) return false;
		return true;
	});

	const score = (item) => {
		const id = item.sessionId ?? item.id;
		const isPinned = pinned.has(id);
		const sameDir = normDir !== null && normalizeDir(item.cwd) === normDir;
		const sameTitle = normName !== "" && titleOfSummary(item).toLowerCase() === normName;
		if (!sameDir && !(isPinned && sameTitle)) return -1;
		let tier = 0;
		if (isPinned && sameDir) tier = 4;
		else if (isPinned && sameTitle) tier = 3;
		else if (sameDir && item.blank !== true) tier = 2;
		else if (sameDir) tier = 1;
		return tier;
	};

	let best = null;
	let bestTier = -1;
	let bestTime = Number.NEGATIVE_INFINITY;
	for (const item of candidates) {
		const tier = score(item);
		if (tier < 0) continue;
		const time = Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
		if (tier > bestTier || (tier === bestTier && time > bestTime)) {
			best = item;
			bestTier = tier;
			bestTime = time;
		}
	}
	return best ? (best.sessionId ?? best.id) : null;
}

/** 生成投递给目标常驻子模块的结构化派单消息。 */
export function formatDispatchPrompt(record) {
	const lines = [
		`[主会话派单 | taskId: ${record.taskId}]`,
		`指派模块：${record.module}`,
		`任务标题：${record.title}`,
		"",
		"任务内容：",
		record.task
	];
	if (record.expectedOutput) {
		lines.push("", `期望交付：${record.expectedOutput}`);
	}
	lines.push(
		"",
		"执行要求：",
		"1. 按本模块 AGENTS.md 与既有权限边界完成任务，不越权、不再向其他模块套娃派单。",
		record.replyToMain !== false
			? `2. 完成、阻塞或需要用户拍板时，务必调用 pod_report_main（taskId: "${record.taskId}"）把结果交回主会话，并在本会话保留简明记录。`
			: "2. 本单无需回传主会话，直接在本会话完成并留档即可。"
	);
	return lines.join("\n");
}

/** 生成回传给主会话（Pod）的结构化交卷消息。 */
export function formatReportPrompt(record) {
	const report = record.report ?? {};
	const statusLabel = STATUS_LABELS[report.status] ?? report.status ?? "已回报";
	const lines = [
		`[模块任务回执 | taskId: ${record.taskId}]`,
		`来源模块：${record.module}`,
		`任务标题：${record.title}`,
		`执行状态：${statusLabel}`,
		"",
		"结果摘要：",
		report.summary || "（无摘要）"
	];
	if (report.artifactPath) {
		lines.push("", `产出路径：${report.artifactPath}`);
	}
	if (report.needsDecision) {
		lines.push("", `需要用户拍板：${report.needsDecision}`);
		if (report.recommendedOption) {
			lines.push(`建议方案：${report.recommendedOption}`);
		}
	}
	lines.push(
		"",
		"请用你平时和用户聊天的简洁口吻，把结果直接转告给用户；如有需拍板项，把问题和建议方案放最后等用户确认。若产生状态变化，记入今日账本。"
	);
	return lines.join("\n");
}

/** 生成子模块主动向主会话（Pod）提交的提权/协助申请信封。 */
export function formatModuleRequestPrompt(record) {
	const req = record.request ?? {};
	const lines = [
		`[模块提权/协助申请 | taskId: ${record.taskId}]`,
		`申请模块：${record.module}`,
		`申请事项：${record.title}`,
		"",
		"申请原因与阻塞点：",
		req.reason || "（无说明）"
	];
	if (req.commands) {
		lines.push("", "模块建议的操作/命令（供复核）：", req.commands);
	}
	if (req.expectedResult) {
		lines.push("", `完成后期望验收：${req.expectedResult}`);
	}
	lines.push(
		"",
		"主会话处理指引：",
		"1. 复核上述请求是否安全合规（不碰 SSH/防火墙/无关凭据）。",
		"2. 若环境已授予 dsh 免密 sudo，可直接向用户发起单次确认并执行（涉及 sudo 时界面会自动弹窗请用户点一次允许）；若环境未授 sudo 或属高危系统改造，再整理操作单给用户。",
		`3. 完成后向用户汇报结果；如需模块复验，可用 pod_dispatch_module 派回 ${record.module} 执行验证。`
	);
	return lines.join("\n");
}

function makeSignal(exec) {
	if (exec?.signal && typeof exec.signal.throwIfAborted === "function") return exec.signal;
	return new AbortController().signal;
}

/** 构建模块派单总线运行时与三个 Agent 工具定义（便于单测 mock 宿主服务）。 */
export function createModuleBus({
	resolved,
	dshHome = null,
	sessionController,
	workspaceController = null,
	workspaceRegistry = null,
	makeDir = mkdir,
	now = () => new Date()
}) {
	const workDir = resolved.workDir;
	const controlRoot = typeof dshHome === "string" && dshHome !== "" ? dshHome : workDir;
	const getWorkspaceController = () => (typeof workspaceController === "function" ? workspaceController() : workspaceController);
	const getWorkspaceRegistry = () => (typeof workspaceRegistry === "function" ? workspaceRegistry() : workspaceRegistry);
	let writeChain = Promise.resolve();
	const serialize = (fn) => {
		const next = writeChain.then(fn, fn);
		writeChain = next.then(() => {}, () => {});
		return next;
	};

	const readRegistrySets = () => {
		const reg = getWorkspaceRegistry();
		return {
			pinnedIds: Array.isArray(reg?.pinnedSessionIds) ? reg.pinnedSessionIds : [],
			archivedIds: Array.isArray(reg?.archivedSessionIds) ? reg.archivedSessionIds : []
		};
	};

	async function resolveOrCreateModuleSession(mod, excludeSessionId, signal) {
		const listRes = await sessionController.list({}, signal);
		const items = Array.isArray(listRes?.items) ? listRes.items : [];
		const { pinnedIds, archivedIds } = readRegistrySets();
		const targetDir = mod.dir ?? workDir;
		const existingId = pickExistingSession(items, {
			targetDir,
			targetName: mod.name,
			pinnedIds,
			archivedIds,
			excludeSessionId
		});
		if (existingId) {
			return { sessionId: existingId, createdSession: false };
		}

		await makeDir(targetDir, { recursive: true, mode: 0o750 });
		const wsCtrl = getWorkspaceController();
		let workspaceId = null;
		if (typeof wsCtrl?.create === "function") {
			try {
				const wsRes = await wsCtrl.create({ path: targetDir });
				const ws = wsRes?.workspace ?? wsRes?.value?.workspace ?? wsRes;
				if (typeof ws?.workspaceId === "string") workspaceId = ws.workspaceId;
				else if (typeof ws?.id === "string") workspaceId = ws.id;
			} catch {
				workspaceId = null;
			}
		}
		const created = await sessionController.create(workspaceId ? { workspaceId } : { cwd: targetDir });
		const sessionId = created?.sessionId;
		if (typeof sessionId !== "string" || sessionId === "") {
			throw new Error(`无法为模块 ${mod.name} 创建常驻会话`);
		}
		if (typeof sessionController.rename === "function") {
			try {
				await sessionController.rename({ sessionId, title: mod.name });
			} catch {
				// 标题同步失败不阻断派单
			}
		}
		if (typeof wsCtrl?.pinSession === "function") {
			try {
				await wsCtrl.pinSession({ sessionId });
			} catch {
				// 置顶失败不阻断派单
			}
		}
		return { sessionId, createdSession: true };
	}

	async function resolveMainSession(preferredSessionId, excludeSessionId, signal) {
		const listRes = await sessionController.list({}, signal);
		const items = Array.isArray(listRes?.items) ? listRes.items : [];
		const { pinnedIds, archivedIds } = readRegistrySets();
		const archived = new Set(archivedIds.map(String));
		if (
			typeof preferredSessionId === "string"
			&& preferredSessionId !== ""
			&& !archived.has(preferredSessionId)
			&& items.some((item) => (item.sessionId ?? item.id) === preferredSessionId && item.origin !== "subagent")
		) {
			return preferredSessionId;
		}
		return pickExistingSession(items, {
			targetDir: workDir,
			targetName: POD_MAIN_TITLE,
			pinnedIds,
			archivedIds,
			excludeSessionId
		});
	}

	async function deliverBusMessage(sessionId, { text, summary }, signal) {
		if (typeof sessionController.resolveAgent === "function") {
			const resolvedAgent = await sessionController.resolveAgent(sessionId);
			if (resolvedAgent?.error) throw resolvedAgent.error;
			const agent = resolvedAgent?.agent ?? (typeof resolvedAgent?.followup === "function" ? resolvedAgent : null);
			if (agent && typeof agent.followup === "function") {
				const message = Object.freeze({
					id: randomUUID(),
					role: "user",
					content: Object.freeze([Object.freeze({ type: "text", text })]),
					source: Object.freeze({
						kind: "pod-module-bus",
						form: "notice",
						summary: shortText(summary || "模块任务状态更新", 120)
					})
				});
				agent.followup(message);
				return "trigger";
			}
		}
		await sessionController.prompt({
			requestId: randomUUID(),
			sessionId,
			mode: "queue",
			content: [{ type: "text", text }]
		}, signal);
		return "prompt";
	}

	async function dispatchModule(rawArgs, exec) {
		const signal = makeSignal(exec);
		const caller = resolveCallerIdentity(exec, resolved);
		if (caller.role === "subagent") {
			throw new Error("子智能体不能直接向常驻子模块派单，请回报主会话统一调度。");
		}
		if (caller.role === "module") {
			throw new Error(`子模块 ${caller.moduleName} 不能互相派单（防套娃）；如需跨模块协作，请调用 pod_report_main 回报主会话由主会话统一调度。`);
		}

		const mod = findTargetModule(resolved, rawArgs?.module);
		if (!mod) {
			const available = (resolved.modules ?? []).map((m) => m.name).join(" / ") || "(无)";
			throw new Error(`未找到目标模块「${String(rawArgs?.module ?? "")}」，可用模块：${available}`);
		}

		const control = await loadControlState(controlRoot);
		if (control.globalPaused) {
			throw new Error("全局急停已开启，已拒绝向子模块派单；请先在控制台恢复运行。");
		}
		const rawPaused = control.pausedModules;
		const pausedSlugs = Array.isArray(rawPaused)
			? rawPaused.map((m) => String(m).toLowerCase())
			: (rawPaused && typeof rawPaused === "object" ? Object.keys(rawPaused).map((m) => String(m).toLowerCase()) : []);
		const pausedSet = new Set(pausedSlugs);
		if (pausedSet.has(mod.name.toLowerCase())) {
			throw new Error(`模块 ${mod.name} 当前处于暂停状态，已拒绝派单。`);
		}

		const task = typeof rawArgs?.task === "string" ? rawArgs.task.trim() : "";
		if (task === "") throw new Error("task 不能为空。");
		if (task.length > 8000) throw new Error("task 过长（上限 8000 字），请把大段正文落盘后传路径。");

		const title = shortText(typeof rawArgs?.title === "string" && rawArgs.title.trim() !== "" ? rawArgs.title : task.split(/\r?\n/)[0], 48);
		const expectedOutput = typeof rawArgs?.expectedOutput === "string" && rawArgs.expectedOutput.trim() !== ""
			? shortText(rawArgs.expectedOutput, 400)
			: null;
		const replyToMain = rawArgs?.replyToMain !== false;

		const { sessionId: targetSessionId, createdSession } = await resolveOrCreateModuleSession(mod, caller.sessionId, signal);
		const stamp = now().toISOString();
		const taskId = `pod-task-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
		const record = {
			taskId,
			module: mod.name,
			moduleDir: mod.dir ?? workDir,
			title,
			task,
			expectedOutput,
			sourceSessionId: caller.sessionId,
			targetSessionId,
			replyToMain,
			status: "queued",
			createdAt: stamp,
			updatedAt: stamp,
			reportedAt: null,
			report: null
		};

		await serialize(async () => {
			const tasks = await loadModuleTasks(workDir);
			tasks.unshift(record);
			await saveModuleTasks(workDir, tasks);
		});

		try {
			await deliverBusMessage(targetSessionId, {
				text: formatDispatchPrompt(record),
				summary: `主会话派单 → ${mod.name}：${title}`
			}, signal);
		} catch (error) {
			await serialize(async () => {
				const tasks = await loadModuleTasks(workDir);
				const found = tasks.find((t) => t.taskId === taskId);
				if (found) {
					found.status = "failed";
					found.updatedAt = now().toISOString();
					found.report = { status: "failed", summary: `派单投递失败：${String(error?.message ?? error)}` };
					await saveModuleTasks(workDir, tasks);
				}
			});
			throw new Error(`向模块 ${mod.name} 投递任务失败：${String(error?.message ?? error)}`);
		}

		return {
			ok: true,
			taskId,
			module: mod.name,
			targetSessionId,
			createdSession,
			status: "queued",
			replyToMain
		};
	}

	async function reportMain(rawArgs, exec) {
		const signal = makeSignal(exec);
		const caller = resolveCallerIdentity(exec, resolved);
		const taskId = typeof rawArgs?.taskId === "string" ? rawArgs.taskId.trim() : "";
		if (taskId === "") throw new Error("taskId 不能为空。");

		const status = typeof rawArgs?.status === "string" ? rawArgs.status.trim() : "";
		if (!MODULE_TASK_REPORT_STATUSES.includes(status)) {
			throw new Error(`status 必须为 ${MODULE_TASK_REPORT_STATUSES.join(" / ")} 之一。`);
		}

		const summary = typeof rawArgs?.summary === "string" ? rawArgs.summary.trim() : "";
		if (summary === "") throw new Error("summary 不能为空。");

		const artifactPath = typeof rawArgs?.artifactPath === "string" && rawArgs.artifactPath.trim() !== ""
			? shortText(rawArgs.artifactPath, 300)
			: null;
		const needsDecision = typeof rawArgs?.needsDecision === "string" && rawArgs.needsDecision.trim() !== ""
			? shortText(rawArgs.needsDecision, 600)
			: null;
		const recommendedOption = typeof rawArgs?.recommendedOption === "string" && rawArgs.recommendedOption.trim() !== ""
			? shortText(rawArgs.recommendedOption, 300)
			: null;

		const updated = await serialize(async () => {
			const tasks = await loadModuleTasks(workDir);
			const record = tasks.find((t) => t.taskId === taskId);
			if (!record) throw new Error(`未找到任务单 ${taskId}，请先用 pod_list_module_tasks 核对。`);
			if (record.reportedAt !== null) {
				throw new Error(`任务单 ${taskId} 已于 ${record.reportedAt} 提交过回执，无需重复回传。`);
			}
			if (
				(caller.sessionId && record.sourceSessionId && caller.sessionId === record.sourceSessionId)
				|| (caller.role === "main" && (caller.sessionId !== null || caller.cwd !== null))
			) {
				throw new Error("主会话不需要调用 pod_report_main 向自己交卷。");
			}
			if (caller.role === "module" && caller.moduleName && caller.moduleName !== record.module) {
				throw new Error(`任务单 ${taskId} 归属模块 ${record.module}，当前模块 ${caller.moduleName} 无权代交卷。`);
			}
			const stamp = now().toISOString();
			record.status = status;
			record.reportedAt = stamp;
			record.updatedAt = stamp;
			record.report = {
				status,
				summary: shortText(summary, 2000),
				artifactPath,
				needsDecision,
				recommendedOption
			};
			await saveModuleTasks(workDir, tasks);
			return { ...record };
		});

		let deliveredToMain = false;
		let mainSessionId = null;
		let deliveryError = null;
		if (updated.replyToMain !== false) {
			try {
				mainSessionId = await resolveMainSession(updated.sourceSessionId, caller.sessionId, signal);
				if (mainSessionId) {
					const statusLabel = STATUS_LABELS[updated.status] ?? updated.status;
					await deliverBusMessage(mainSessionId, {
						text: formatReportPrompt(updated),
						summary: `${updated.module} 回报（${statusLabel}）：${updated.title}`
					}, signal);
					deliveredToMain = true;
				}
			} catch (error) {
				deliveryError = shortText(String(error?.message ?? error), 200);
			}
		}

		return {
			ok: true,
			taskId: updated.taskId,
			module: updated.module,
			status: updated.status,
			deliveredToMain,
			mainSessionId,
			...(deliveryError ? { deliveryError } : {})
		};
	}

	async function listTasks(rawArgs) {
		const modFilter = typeof rawArgs?.module === "string" && rawArgs.module.trim() !== ""
			? rawArgs.module.trim().toLowerCase()
			: null;
		const statusFilter = typeof rawArgs?.status === "string" && rawArgs.status.trim() !== ""
			? rawArgs.status.trim().toLowerCase()
			: null;
		const limit = Number.isInteger(rawArgs?.limit) ? Math.min(Math.max(rawArgs.limit, 1), 50) : 20;
		let tasks = await loadModuleTasks(workDir);
		if (modFilter) tasks = tasks.filter((t) => String(t.module || "").toLowerCase() === modFilter);
		if (statusFilter) tasks = tasks.filter((t) => String(t.status || "").toLowerCase() === statusFilter);
		tasks = tasks.slice(0, limit).map((t) => ({
			taskId: t.taskId,
			module: t.module,
			title: t.title,
			status: t.status,
			createdAt: t.createdAt,
			updatedAt: t.updatedAt,
			reportedAt: t.reportedAt,
			summary: t.report?.summary ?? null,
			needsDecision: t.report?.needsDecision ?? null
		}));
		return { ok: true, count: tasks.length, tasks };
	}

	async function requestMain(rawArgs, exec) {
		const signal = makeSignal(exec);
		const caller = resolveCallerIdentity(exec, resolved);
		if (caller.role === "subagent") {
			throw new Error("子智能体不能直接向主会话提交提权申请，请回报父会话由主会话统一处理。");
		}
		if (caller.role !== "module" || !caller.moduleName) {
			throw new Error("pod_request_main 仅限常驻子模块调用；主会话本身已具备最高执行权，无需向自己申请。");
		}

		const control = await loadControlState(controlRoot);
		if (control.globalPaused) {
			throw new Error("全局急停已开启，已拒绝提交跨会话提权/协助申请。");
		}
		const rawPaused = control.pausedModules;
		const pausedSlugs = Array.isArray(rawPaused)
			? rawPaused.map((m) => String(m).toLowerCase())
			: (rawPaused && typeof rawPaused === "object" ? Object.keys(rawPaused).map((m) => String(m).toLowerCase()) : []);
		if (pausedSlugs.includes(caller.moduleName.toLowerCase())) {
			throw new Error(`模块 ${caller.moduleName} 当前处于暂停状态，已拒绝提交申请。`);
		}

		const title = shortText(typeof rawArgs?.title === "string" ? rawArgs.title : "", 64);
		if (title === "") throw new Error("title 不能为空。");
		const reason = shortText(typeof rawArgs?.reason === "string" ? rawArgs.reason : "", 2000);
		if (reason === "") throw new Error("reason 不能为空。");
		const commands = typeof rawArgs?.commands === "string" && rawArgs.commands.trim() !== ""
			? shortText(rawArgs.commands, 4000)
			: null;
		const expectedResult = typeof rawArgs?.expectedResult === "string" && rawArgs.expectedResult.trim() !== ""
			? shortText(rawArgs.expectedResult, 400)
			: null;

		const mainSessionId = await resolveMainSession(null, caller.sessionId, signal);
		const stamp = now().toISOString();
		const taskId = `pod-req-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
		const record = {
			taskId,
			kind: "request",
			module: caller.moduleName,
			moduleDir: caller.cwd ?? workDir,
			title,
			task: reason,
			expectedOutput: expectedResult,
			sourceSessionId: mainSessionId,
			targetSessionId: caller.sessionId,
			replyToMain: true,
			status: "needs_decision",
			createdAt: stamp,
			updatedAt: stamp,
			reportedAt: stamp,
			request: { reason, commands, expectedResult },
			report: {
				status: "needs_decision",
				summary: reason,
				artifactPath: null,
				needsDecision: title,
				recommendedOption: commands ? "由主会话复核命令并经用户弹窗确认后提权执行" : null
			}
		};

		await serialize(async () => {
			const tasks = await loadModuleTasks(workDir);
			tasks.unshift(record);
			await saveModuleTasks(workDir, tasks);
		});

		let deliveredToMain = false;
		let deliveryError = null;
		if (mainSessionId) {
			try {
				await deliverBusMessage(mainSessionId, {
					text: formatModuleRequestPrompt(record),
					summary: `${caller.moduleName} 申请提权/协助：${title}`
				}, signal);
				deliveredToMain = true;
			} catch (error) {
				deliveryError = shortText(String(error?.message ?? error), 200);
			}
		}

		return {
			ok: true,
			taskId,
			module: caller.moduleName,
			deliveredToMain,
			mainSessionId,
			...(deliveryError ? { deliveryError } : {})
		};
	}

	function buildTools() {
		const moduleNames = (resolved.modules ?? []).map((m) => `${m.name}${m.desc ? `（${m.desc}）` : ""}`).join("、") || "Inbox、Todo、Ops、Surf、Radar";
		return [
			{
				name: "pod_dispatch_module",
				description: `从主会话（Pod）向常驻子模块派发任务并自动唤醒该模块会话执行（可用模块：${moduleNames}）。仅限主会话调用；禁止子模块互相派单。任务会持久落盘，子模块完成后将通过 pod_report_main 自动交回主会话。`,
				parameters: {
					type: "object",
					properties: {
						module: { type: "string", description: `目标常驻子模块名（如 Inbox / Todo / Ops / Surf / Radar）。` },
						title: { type: "string", description: "一句话任务标题（可选，默认取 task 首行）。" },
						task: { type: "string", description: "完整、自包含的任务说明与上下文。" },
						expectedOutput: { type: "string", description: "期望子模块交付的结果形态或路径（可选）。" },
						replyToMain: { type: "boolean", description: "子模块完成后是否自动回传唤醒主会话，默认 true。" }
					},
					required: ["module", "task"],
					additionalProperties: false
				},
				output: {
					schema: {
						type: "object",
						properties: {
							ok: { type: "boolean" },
							taskId: { type: "string" },
							module: { type: "string" },
							targetSessionId: { type: "string" },
							createdSession: { type: "boolean" },
							status: { type: "string" },
							replyToMain: { type: "boolean" }
						},
						required: ["ok", "taskId", "module", "targetSessionId", "status"]
					},
					render: (_args, value) => [{
						type: "text",
						text: `已派单给模块 ${value.module}（taskId: ${value.taskId}${value.createdSession ? "，已自动创建并置顶模块会话" : ""}）。${value.replyToMain !== false ? "完成后将自动回报主会话。" : ""}`
					}]
				},
				timeoutMs: TOOL_TIMEOUT_MS,
				execute: (args, exec) => dispatchModule(args, exec)
			},
			{
				name: "pod_report_main",
				description: "常驻子模块完成主会话派单、遇到阻塞或需要用户拍板时调用，将结构化回执写回任务单并自动唤醒主会话（Pod）汇总给用户。每个 taskId 仅可交卷一次。",
				parameters: {
					type: "object",
					properties: {
						taskId: { type: "string", description: "派单消息中的 taskId。" },
						status: { type: "string", enum: [...MODULE_TASK_REPORT_STATUSES], description: "执行结果状态：completed / blocked / needs_decision / failed。" },
						summary: { type: "string", description: "面向主会话的简明结果摘要（关键数字、结论、原因）。" },
						artifactPath: { type: "string", description: "产出文件或报告路径（可选）。" },
						needsDecision: { type: "string", description: "当 status 为 needs_decision 时，说明需要用户拍板的具体事项（可选）。" },
						recommendedOption: { type: "string", description: "配合 needsDecision 给出的明确默认建议（可选）。" }
					},
					required: ["taskId", "status", "summary"],
					additionalProperties: false
				},
				output: {
					schema: {
						type: "object",
						properties: {
							ok: { type: "boolean" },
							taskId: { type: "string" },
							module: { type: "string" },
							status: { type: "string" },
							deliveredToMain: { type: "boolean" },
							mainSessionId: { oneOf: [{ type: "string" }, { type: "null" }] },
							deliveryError: { type: "string" }
						},
						required: ["ok", "taskId", "module", "status", "deliveredToMain"]
					},
					render: (_args, value) => [{
						type: "text",
						text: `已提交模块 ${value.module} 任务回执（taskId: ${value.taskId}，状态：${STATUS_LABELS[value.status] ?? value.status}）${value.deliveredToMain ? "，已自动通知主会话。" : value.deliveryError ? `，已落盘存档（主会话自动唤醒未送达：${value.deliveryError}）。` : "，已落盘存档。"}`
					}]
				},
				timeoutMs: TOOL_TIMEOUT_MS,
				execute: (args, exec) => reportMain(args, exec)
			},
			{
				name: "pod_request_main",
				description: "常驻子模块在直接服务用户过程中，遇到需要 sudo/root 提权安装（如 Docker/浏览器依赖/系统包）或跨模块协助且没有派单 taskId 时调用，主动向主会话（Pod）提交申请并唤醒主会话处理。",
				parameters: {
					type: "object",
					properties: {
						title: { type: "string", description: "一句话申请标题（如「安装 Docker 与 Pod 浏览器」）。" },
						reason: { type: "string", description: "申请原因、当前缺失项与所需权限说明。" },
						commands: { type: "string", description: "建议主会话复核并执行的命令或步骤摘要（可选）。" },
						expectedResult: { type: "string", description: "期望主会话完成后如何验收或通知本模块（可选）。" }
					},
					required: ["title", "reason"],
					additionalProperties: false
				},
				output: {
					schema: {
						type: "object",
						properties: {
							ok: { type: "boolean" },
							taskId: { type: "string" },
							module: { type: "string" },
							deliveredToMain: { type: "boolean" },
							mainSessionId: { oneOf: [{ type: "string" }, { type: "null" }] },
							deliveryError: { type: "string" }
						},
						required: ["ok", "taskId", "module", "deliveredToMain"]
					},
					render: (_args, value) => [{
						type: "text",
						text: `已由模块 ${value.module} 向主会话 Pod 提交提权/协助申请（taskId: ${value.taskId}）${value.deliveredToMain ? "，已自动唤醒主会话处理。" : value.deliveryError ? `，已落盘存档（主会话自动唤醒未送达：${value.deliveryError}）。` : "，已落盘存档。"}`
					}]
				},
				timeoutMs: TOOL_TIMEOUT_MS,
				execute: (args, exec) => requestMain(args, exec)
			},
			{
				name: "pod_list_module_tasks",
				description: "只读查看近期主会话与子模块之间的派单记录、状态与回执摘要，可按 module 或 status 过滤。",
				parameters: {
					type: "object",
					properties: {
						module: { type: "string", description: "按模块名过滤（可选，如 Ops / Todo）。" },
						status: { type: "string", enum: ["queued", ...MODULE_TASK_REPORT_STATUSES], description: "按状态过滤（可选）。" },
						limit: { type: "integer", description: "返回条数上限（1–50，默认 20）。" }
					},
					additionalProperties: false
				},
				output: {
					schema: {
						type: "object",
						properties: {
							ok: { type: "boolean" },
							count: { type: "integer" },
							tasks: { type: "array", items: { type: "object" } }
						},
						required: ["ok", "count", "tasks"]
					},
					render: (_args, value) => [{
						type: "text",
						text: value.count === 0
							? "当前没有匹配的跨模块任务单。"
							: value.tasks.map((t) => `- [${STATUS_LABELS[t.status] ?? t.status}] ${t.module} | ${t.taskId} | ${t.title}${t.summary ? ` — ${shortText(t.summary, 80)}` : ""}`).join("\n")
					}]
				},
				isConcurrencySafe: () => true,
				timeoutMs: TOOL_TIMEOUT_MS,
				execute: (args) => listTasks(args)
			}
		];
	}

	return { dispatchModule, reportMain, requestMain, listTasks, buildTools };
}

/** 将模块派单总线注册进 DSH 宿主（缺少 tools 或 sessionController 时静默跳过）。 */
export function installModuleBus(ctx, resolved, { dshHome = null, makeDir = mkdir } = {}) {
	if (typeof ctx?.inject !== "function") return;
	ctx.inject(["tools", "sessionController"], (host) => {
		const register = host?.tools?.register;
		if (typeof register !== "function" || !host.sessionController) return;
		const bus = createModuleBus({
			resolved,
			dshHome,
			sessionController: host.sessionController,
			workspaceController: () => host.get?.("workspaceController") ?? host.workspaceController ?? null,
			workspaceRegistry: () => host.get?.("workspaceRegistry") ?? host.workspaceRegistry ?? null,
			makeDir
		});
		const disposers = [];
		const toolNames = [];
		for (const def of bus.buildTools()) {
			const off = register.call(host.tools, def);
			if (typeof off === "function") disposers.push(off);
			toolNames.push(def.name);
		}
		host.logger?.info?.(`dsh-pod-ui: registered module bus tools (${toolNames.join(", ")})`);
		const cleanup = () => {
			for (const off of disposers.splice(0)) {
				try { off(); } catch { /* ignore */ }
			}
		};
		host.effect?.(() => cleanup, "pod-ui: module dispatch bus");
		host.on?.("dispose", cleanup);
	});
}
