// 记忆工作台 & Pod 控制台的纯函数辅助（无 DOM 依赖，便于单测；构建时内嵌进 lib/client.js）。

export const CONSOLE_TABS = [
	{ id: "memory", label: "记忆治理" },
	{ id: "sentinel", label: "健康巡检" },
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
