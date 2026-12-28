// 记忆工作台 & Pod 控制台的纯函数辅助（无 DOM 依赖，便于单测；构建时内嵌进 lib/client.js）。

export const CONSOLE_TABS = [
	{ id: "memory", label: "记忆治理" },
	{ id: "sentinel", label: "健康巡检" },
	{ id: "control", label: "调度与急停" },
	{ id: "secrets", label: "密文保险箱" },
	{ id: "presets", label: "场景预设包" },
	{ id: "bridge", label: "外部 IM 桥接" }
];

/** 判断路径是否属于长期记忆文件（memory/<name>.md），返回纯文件名或 null。 */
export function memoryFileNameFromPath(filePath) {
	if (typeof filePath !== "string" || !filePath.startsWith("memory/")) return null;
	const name = filePath.slice("memory/".length);
	return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.md$/.test(name) && !name.includes("..") ? name : null;
}

/** 将预算指标格式化为进度条展示数据。 */
export function formatBudgetSummary(budget) {
	if (!budget || typeof budget !== "object") {
		return { percent: 0, tone: "ok", text: "0 / 200 行 · 0.0 / 24 KB", note: "每次对话自动载入前 200 行或 24 KB" };
	}
	const lines = Number(budget.lines) || 0;
	const maxLines = Number(budget.maxLines) || 200;
	const bytes = Number(budget.bytes) || 0;
	const maxBytes = Number(budget.maxBytes) || 24 * 1024;
	const ratio = Math.max(maxLines > 0 ? lines / maxLines : 0, maxBytes > 0 ? bytes / maxBytes : 0);
	const percent = Math.min(100, Math.round(ratio * 100));
	const tone = budget.level === "over" || ratio > 1 ? "over" : budget.level === "warn" || ratio >= 0.8 ? "warn" : "ok";
	const text = `${lines} / ${maxLines} 行 · ${(bytes / 1024).toFixed(1)} / ${(maxBytes / 1024).toFixed(0)} KB`;
	const truncated = Math.max(0, Number(budget.truncatedLines) || (lines - maxLines));
	const note = tone === "over"
		? `已超出预算${truncated > 0 ? `（末尾 ${truncated} 行不会载入）` : ""}，建议一键归档旧条目`
		: tone === "warn"
			? "已接近 80% 预算上限，每次对话仅载入前 200 行 / 24 KB"
			: "每次对话自动载入前 200 行或 24 KB";
	return { percent, tone, text, note };
}

/** 解析 git unified diff 文本，供前端彩色渲染。 */
export function parseUnifiedDiff(diffText) {
	if (typeof diffText !== "string" || diffText.trim() === "") return [];
	return diffText.split(/\r?\n/).map((line) => {
		if (line.startsWith("@@")) return { kind: "hunk", text: line };
		if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) {
			return { kind: "meta", text: line };
		}
		if (line.startsWith("+")) return { kind: "add", text: line };
		if (line.startsWith("-")) return { kind: "del", text: line };
		return { kind: "ctx", text: line };
	});
}

/** Sentinel 总体状态中文标签与色调。 */
export function sentinelStatusMeta(status) {
	switch (status) {
		case "critical": return { label: "高危告警", tone: "critical" };
		case "error": return { label: "存在异常", tone: "error" };
		case "warn": return { label: "需留意", tone: "warn" };
		default: return { label: "健康", tone: "ok" };
	}
}

/**
 * 聚合跨模块「待我拍板（Waiting for You）」条目：
 * 1) 任何会话 / 子智能体的实时 pendingInteraction（审批或提问）；
 * 2) Muse 外援审批中的任务；
 * 3) 宿主密文保险箱中待填写的密文申请单。
 */
export function collectWaitingItems({ byId = {}, sessionStatusMap = null, museTasks = [], secretRequests = [], routerId = null } = {}) {
	const items = [];
	const seenSessions = new Set();

	if (sessionStatusMap && typeof sessionStatusMap.forEach === "function") {
		sessionStatusMap.forEach((st, sid) => {
			if (!st?.pendingInteraction) return;
			const summary = byId?.[sid];
			const targetSessionId = summary?.parentId && byId?.[summary.parentId] ? summary.parentId : sid;
			if (seenSessions.has(targetSessionId)) return;
			seenSessions.add(targetSessionId);
			const target = byId?.[targetSessionId];
			const label = targetSessionId === routerId
				? "Pod 主会话"
				: (target?.title || summary?.title || "后台任务").trim();
			items.push({
				id: `session:${targetSessionId}`,
				kind: "approval",
				title: `${label} 等待你的确认`,
				sub: summary?.parentId ? "子智能体触发红线审批 / 提问" : "当前会话有待拍板动作",
				sessionId: targetSessionId
			});
		});
	}

	for (const task of Array.isArray(museTasks) ? museTasks : []) {
		if (task?.status !== "awaiting-approval") continue;
		items.push({
			id: `muse:${task.id}`,
			kind: "muse",
			title: `Muse 等待审批：${task.title || task.id}`,
			sub: "点击前往 Surf / 会话处理",
			sessionId: task.sessionId ?? routerId
		});
	}

	for (const req of Array.isArray(secretRequests) ? secretRequests : []) {
		if (!req?.id) continue;
		items.push({
			id: `secret:${req.id}`,
			kind: "secret",
			title: `待填写密文：${req.label || req.id}`,
			sub: req.reason || `请求方：${req.requestedBy || "Pod"}（加密入库，不进对话）`,
			secretId: req.id
		});
	}

	return items;
}

/** 判断模块名或目录是否处于暂停状态（全局急停或单模块暂停）。 */
export function isModulePaused(controlState, name, slug = null) {
	if (!controlState || typeof controlState !== "object") return false;
	if (controlState.globalPaused === true) return true;
	const paused = controlState.pausedModules ?? {};
	const key = typeof slug === "string" && slug !== "" ? slug.toLowerCase() : String(name ?? "").trim().toLowerCase();
	return Boolean(key && paused[key]);
}
