/**
 * 零 LLM 消耗的只读健康巡检器（Sentinel，灵感来自 OpenMausBot Sentinel）：
 * - 严格只读：绝不修改 workDir 内的记忆、账本或配置；
 * - 隐私安全：扫描记忆中的疑似密钥泄露时，只输出文件名、行号与类型，绝不输出明文；
 * - 故障聚类：把近期账本中的失败/超时/异常按归一化签名归并，避免重复刷屏；
 * - 独立输出边界：CLI 写报告时拒绝输出到 workDir 内部目录。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { inspectSetupStatus } from "./bootstrap.js";
import { computeMemoryBudget, validMemoryName } from "./memory-store.js";
import { redactSecrets, scanSecrets } from "./redact.js";

const LEDGER_NAME_RE = /^(\d{4})-(\d{2})-(\d{2})\.md$/;
const ERROR_LINE_RE = /(?:\bFAIL\b|\bERROR\b|\bETIMEDOUT\b|\bECONNREFUSED\b|\bEACCES\b|\bENOENT\b|失败|超时|报错|异常|崩溃)/i;
const FALSE_POSITIVE_RE = /(?:FAIL\s*[:：]?\s*0\b|0\s*(?:个|条|项)?\s*(?:FAIL|失败|异常|错误)|无(?:失败|异常|报错)|未发现(?:异常|错误|失败)|没有(?:异常|失败)|PASS\s+\d+\s*\/\s*FAIL\s*0)/i;
const STALLED_REQ_MS = 15 * 60 * 1000;

const SEVERITY_ORDER = { critical: 0, error: 1, warn: 2, info: 3 };

function fingerprint(parts) {
	return createHash("sha256").update(parts.join("|"), "utf8").digest("hex").slice(0, 12);
}

function normalizeSignature(line) {
	return line
		.replace(/20\d{2}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?/g, "<ts>")
		.replace(/\b[0-9a-f]{7,40}\b/gi, "<hex>")
		.replace(/\b\d+\b/g, "<n>")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120);
}

function localDayString(date) {
	const pad = (n) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function scanMemoryHealth(workDir, issues) {
	const memDir = path.join(workDir, "memory");
	let budget = computeMemoryBudget("");
	if (!existsSync(memDir)) return budget;

	const entries = await readdir(memDir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		if (!entry.isFile() || !validMemoryName(entry.name)) continue;
		const full = path.join(memDir, entry.name);
		const st = await lstat(full).catch(() => null);
		if (!st || st.isSymbolicLink() || !st.isFile()) continue;
		const text = await readFile(full, "utf8").catch(() => null);
		if (text === null) continue;

		if (entry.name === "INDEX.md") {
			budget = computeMemoryBudget(text);
			if (budget.level === "over") {
				issues.push({
					id: "memory.index_overflow",
					severity: "error",
					category: "memory",
					title: `memory/INDEX.md 超出加载预算（${budget.lines}/${budget.maxLines} 行，${(budget.bytes / 1024).toFixed(1)}/${(budget.maxBytes / 1024).toFixed(0)} KB）`,
					detail: `有 ${budget.truncatedLines} 行将不会被自动载入上下文；建议在记忆工作台点击「一键归档旧条目」。`,
					count: 1,
					file: "memory/INDEX.md"
				});
			} else if (budget.level === "warn") {
				issues.push({
					id: "memory.index_near_limit",
					severity: "warn",
					category: "memory",
					title: `memory/INDEX.md 接近加载预算（${budget.lines}/${budget.maxLines} 行，${Math.round(budget.ratio * 100)}%）`,
					detail: "建议清理过时条目或使用一键归档保持精简。",
					count: 1,
					file: "memory/INDEX.md"
				});
			}
		}

		const findings = scanSecrets(text);
		if (findings.length > 0) {
			const lines = [...new Set(findings.map((f) => f.line))].slice(0, 8).join(", ");
			const kinds = [...new Set(findings.map((f) => f.kind))].join(", ");
			issues.push({
				id: `memory.secret.${fingerprint([entry.name, kinds])}`,
				severity: "critical",
				category: "security",
				title: `memory/${entry.name} 检测到 ${findings.length} 处疑似明文密钥`,
				detail: `类型：${kinds}；所在行：L${lines}。打开记忆工作台重新保存即可自动脱敏（绝不回显原文）。`,
				count: findings.length,
				file: `memory/${entry.name}`
			});
		}
	}
	return budget;
}

async function scanLedgerErrors(workDir, ledgerDays, now, issues) {
	const logDir = path.join(workDir, ".agent-log");
	if (!existsSync(logDir)) return { scannedFiles: 0 };

	const cutoffDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, ledgerDays - 1));
	const cutoff = localDayString(cutoffDate);
	const entries = await readdir(logDir, { withFileTypes: true }).catch(() => []);
	const files = entries
		.filter((e) => e.isFile() && LEDGER_NAME_RE.test(e.name) && e.name.slice(0, 10) >= cutoff)
		.map((e) => e.name)
		.sort()
		.reverse();

	const clusters = new Map();
	for (const name of files) {
		const full = path.join(logDir, name);
		const text = await readFile(full, "utf8").catch(() => null);
		if (text === null) continue;
		const lines = text.split(/\r?\n/);
		for (const rawLine of lines) {
			const trimmed = rawLine.trim();
			if (trimmed.length < 4 || trimmed.startsWith("#")) continue;
			if (!ERROR_LINE_RE.test(trimmed) || FALSE_POSITIVE_RE.test(trimmed)) continue;
			const safeLine = redactSecrets(trimmed).text;
			const sig = normalizeSignature(safeLine);
			if (sig === "") continue;
			const existing = clusters.get(sig);
			if (existing) {
				existing.count += 1;
				existing.days.add(name.slice(0, 10));
			} else {
				clusters.set(sig, {
					sig,
					sample: safeLine.slice(0, 160),
					count: 1,
					days: new Set([name.slice(0, 10)])
				});
			}
		}
	}

	const sorted = [...clusters.values()].sort((a, b) => b.count - a.count).slice(0, 10);
	for (const cluster of sorted) {
		const days = [...cluster.days].sort().reverse().slice(0, 3).join(", ");
		issues.push({
			id: `ledger.error.${fingerprint([cluster.sig])}`,
			severity: cluster.count >= 3 ? "error" : "warn",
			category: "ledger",
			title: `账本异常记录（${cluster.count} 次 · ${days}）`,
			detail: cluster.sample,
			count: cluster.count,
			file: ".agent-log/"
		});
	}
	return { scannedFiles: files.length };
}

async function scanOpsAndVerify(workDir, { verifyReportPath, podOpsStateDir, now }, issues) {
	// 1. 检查 pod-ops 请求队列是否有超时未处理条目
	const reqDir = path.join(workDir, "modules", "ops", "requests");
	if (existsSync(reqDir)) {
		const doneDir = podOpsStateDir ? path.join(podOpsStateDir, "done") : null;
		const resultsDir = podOpsStateDir ? path.join(podOpsStateDir, "results") : null;
		const entries = await readdir(reqDir, { withFileTypes: true }).catch(() => []);
		const stalled = [];
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
			const resultTxt = entry.name.replace(/\.json$/, ".txt");
			if (doneDir && existsSync(path.join(doneDir, entry.name))) continue;
			if (resultsDir && existsSync(path.join(resultsDir, resultTxt))) continue;
			const st = await lstat(path.join(reqDir, entry.name)).catch(() => null);
			if (st && now.getTime() - st.mtimeMs > STALLED_REQ_MS) {
				stalled.push(entry.name);
			}
		}
		if (stalled.length > 0) {
			issues.push({
				id: "ops.request_stalled",
				severity: "warn",
				category: "ops",
				title: `pod-ops 有 ${stalled.length} 条请求超过 15 分钟未处理`,
				detail: `文件：${stalled.slice(0, 5).join(", ")}。请确认 pod-ops.path / pod-ops.timer 是否在运行。`,
				count: stalled.length,
				file: "modules/ops/requests/"
			});
		}
	}

	// 2. 检查最近一次 pod-verify 端到端自检报告（如果本机可读）
	if (typeof verifyReportPath === "string" && verifyReportPath !== "" && existsSync(verifyReportPath)) {
		const reportText = await readFile(verifyReportPath, "utf8").catch(() => null);
		if (reportText !== null) {
			const failLines = reportText
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter((l) => /^\[?FAIL\]?/i.test(l) || /\|\s*FAIL\s*\|/i.test(l))
				.map((l) => redactSecrets(l).text.slice(0, 140));
			if (failLines.length > 0) {
				issues.push({
					id: "ops.verify_failed",
					severity: "error",
					category: "ops",
					title: `最近一次 pod-verify 巡检存在 ${failLines.length} 项 FAIL`,
					detail: failLines.slice(0, 3).join(" ； "),
					count: failLines.length,
					file: verifyReportPath
				});
			}
		}
	}
}

/** 运行一次完整的只读健康巡检（零 LLM 调用）。 */
export async function runSentinelScan({
	workDir,
	dshHome,
	profileDir = null,
	modules = [],
	ledgerDays = 7,
	verifyReportPath = "/var/lib/pod-verify/latest.txt",
	podOpsStateDir = "/var/lib/pod-ops",
	now = new Date()
} = {}) {
	const issues = [];
	const budget = await scanMemoryHealth(workDir, issues);
	const ledger = await scanLedgerErrors(workDir, ledgerDays, now, issues);
	await scanOpsAndVerify(workDir, { verifyReportPath, podOpsStateDir, now }, issues);

	const setup = inspectSetupStatus({ workDir, dshHome, profileDir, modules });
	if (!setup.rulesReady) {
		issues.push({
			id: "setup.missing_agents",
			severity: "warn",
			category: "setup",
			title: "未检测到全局准则文件（~/.dsh/AGENTS.md）",
			detail: "重启 DSH 或重新启用 dsh-pod-ui 即可自动幂等初始化。",
			count: 1
		});
	}
	if (!setup.memoryReady) {
		issues.push({
			id: "setup.missing_memory",
			severity: "warn",
			category: "setup",
			title: "未检测到记忆索引文件（memory/INDEX.md）",
			detail: "重启 DSH 或在工作区初始化记忆骨架后生效。",
			count: 1
		});
	}
	if (!setup.plugins.email.installed) {
		issues.push({
			id: "setup.optional_email",
			severity: "info",
			category: "setup",
			title: "配套插件 dsh-email 未安装",
			detail: "如需使用 Inbox 邮件管家模块，请先安装并配置 dsh-email。",
			count: 1
		});
	}
	if (!setup.plugins.authGate.installed) {
		issues.push({
			id: "setup.optional_auth_gate",
			severity: "info",
			category: "setup",
			title: "配套插件 dsh-auth-gate 未安装",
			detail: "若通过公网/反代访问 Web UI，建议安装 dsh-auth-gate 启用登录保护。",
			count: 1
		});
	}

	issues.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));

	const summary = {
		total: issues.length,
		critical: issues.filter((i) => i.severity === "critical").length,
		error: issues.filter((i) => i.severity === "error").length,
		warn: issues.filter((i) => i.severity === "warn").length,
		info: issues.filter((i) => i.severity === "info").length
	};

	const status = summary.critical > 0
		? "critical"
		: summary.error > 0
			? "error"
			: summary.warn > 0
				? "warn"
				: "healthy";

	return {
		ok: true,
		scannedAt: now.toISOString(),
		status,
		summary,
		budget,
		ledgerScannedFiles: ledger.scannedFiles,
		setup,
		issues
	};
}

/** 将巡检结果格式化为简洁的纯文本/Markdown 摘要（供 CLI 输出或 IM 桥接推送）。 */
export function formatSentinelSummary(report) {
	const badge = { healthy: "健康", warn: "需留意", error: "存在异常", critical: "高危告警" }[report.status] ?? report.status;
	const lines = [
		`[DSH Pod Sentinel] 状态：${badge}`,
		`巡检时间：${report.scannedAt}`,
		`记忆索引预算：${report.budget.lines}/${report.budget.maxLines} 行（${(report.budget.bytes / 1024).toFixed(1)}/${(report.budget.maxBytes / 1024).toFixed(0)} KB）`,
		`发现项：高危 ${report.summary.critical} · 异常 ${report.summary.error} · 警告 ${report.summary.warn} · 提示 ${report.summary.info}`
	];
	const actionable = (report.issues ?? []).filter((i) => i.severity !== "info").slice(0, 8);
	if (actionable.length > 0) {
		lines.push("", "重点问题：");
		for (const item of actionable) {
			lines.push(`- [${item.severity.toUpperCase()}] ${item.title}`);
			if (item.detail) lines.push(`  ${item.detail}`);
		}
	} else {
		lines.push("", "未发现需要处理的异常项。");
	}
	return lines.join("\n");
}

/**
 * 将巡检 JSON 报告写入独立外部目录。
 * 强制拒绝 --out 落在 workDir 内部，避免污染工作区或触发记忆同步。
 */
export async function writeSentinelReport(report, outDir, workDir) {
	if (typeof outDir !== "string" || !path.isAbsolute(outDir)) {
		throw new Error("outDir must be an absolute path");
	}
	const resolvedOut = path.resolve(outDir);
	if (typeof workDir === "string" && path.isAbsolute(workDir)) {
		const resolvedWork = path.resolve(workDir);
		if (resolvedOut === resolvedWork || resolvedOut.startsWith(`${resolvedWork}${path.sep}`)) {
			throw new Error("refusing to write sentinel report inside workDir");
		}
	}
	await mkdir(resolvedOut, { recursive: true, mode: 0o750 });
	const outPath = path.join(resolvedOut, "sentinel-latest.json");
	await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	return outPath;
}
