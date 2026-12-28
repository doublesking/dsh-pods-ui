#!/usr/bin/env node
/**
 * 独立的零 LLM 健康巡检 CLI（可挂 systemd timer / cron 在进程外运行）。
 * 用法：
 *   node lib/sentinel-cli.js [--work-dir ~/work] [--dsh-home ~/.dsh] [--out /var/lib/pod-sentinel] [--json]
 */
import os from "node:os";
import path from "node:path";
import { defaultDshHome, resolveProfileDir } from "./bootstrap.js";
import { resolvePodConfig } from "./config.js";
import { formatSentinelSummary, runSentinelScan, writeSentinelReport } from "./sentinel.js";

function parseArgs(argv) {
	const opts = { json: false, workDir: null, dshHome: null, outDir: null, ledgerDays: 7 };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--json") opts.json = true;
		else if (arg === "--work-dir" && argv[i + 1]) opts.workDir = path.resolve(argv[++i]);
		else if (arg === "--dsh-home" && argv[i + 1]) opts.dshHome = path.resolve(argv[++i]);
		else if (arg === "--out" && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
		else if (arg === "--days" && argv[i + 1]) opts.ledgerDays = Math.max(1, Number.parseInt(argv[++i], 10) || 7);
	}
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
const home = os.homedir();
const resolved = resolvePodConfig(opts.workDir ? { workDir: opts.workDir } : {}, home);
const dshHome = opts.dshHome ?? defaultDshHome(home);
const profileDir = resolveProfileDir({ moduleUrl: import.meta.url, dshHome });

const report = await runSentinelScan({
	workDir: resolved.workDir,
	dshHome,
	profileDir,
	modules: resolved.modules,
	ledgerDays: opts.ledgerDays
});

if (opts.outDir) {
	await writeSentinelReport(report, opts.outDir, resolved.workDir);
}

process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatSentinelSummary(report)}\n`);
process.exitCode = report.status === "critical" || report.status === "error" ? 1 : 0;
