import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatSentinelSummary, runSentinelScan, writeSentinelReport } from "../lib/sentinel.js";

const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "sentinel-cli.js");

test("Sentinel scans memory secrets (without echoing plaintext), budget overflow, ledger errors, and ops stalls", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "pod-sentinel-"));
	const workDir = path.join(root, "work");
	const dshHome = path.join(root, "dsh");
	const outDir = path.join(root, "sentinel-out");
	await mkdir(path.join(workDir, "memory"), { recursive: true });
	await mkdir(path.join(workDir, ".agent-log"), { recursive: true });
	await mkdir(path.join(workDir, "modules", "ops", "requests"), { recursive: true });
	await mkdir(dshHome, { recursive: true });

	await writeFile(path.join(dshHome, "AGENTS.md"), "# Global Rules\n", "utf8");
	const rawSecret = `ghp_${"ZxCvBnMaSdFgHjKlQwErTy12"}`;
	const bigIndex = ["# 索引", ...Array.from({ length: 205 }, (_, i) => `- item ${i}`), `leaked: ${rawSecret}`].join("\n");
	await writeFile(path.join(workDir, "memory", "INDEX.md"), bigIndex, "utf8");

	const now = new Date("2026-12-28T12:00:00Z");
	await writeFile(path.join(workDir, ".agent-log", "2026-12-28.md"), [
		"# 2026-12-28",
		"- 08:00 巡检 PASS 25 / FAIL 0，无异常",
		"- 09:00 ERROR: fetch https://api.example.com ETIMEDOUT after 3000ms",
		"- 10:00 ERROR: fetch https://api.example.com ETIMEDOUT after 3000ms",
		"- 11:00 ERROR: fetch https://api.example.com ETIMEDOUT after 3000ms"
	].join("\n"), "utf8");

	// Stalled pod-ops request (> 15 min old) vs completed request with results/<id>.txt
	const reqPath = path.join(workDir, "modules", "ops", "requests", "req-1.json");
	const doneReqPath = path.join(workDir, "modules", "ops", "requests", "req-done.json");
	await writeFile(reqPath, JSON.stringify({ action: "service-status" }), "utf8");
	await writeFile(doneReqPath, JSON.stringify({ action: "service-status" }), "utf8");
	const oldTime = new Date(now.getTime() - 30 * 60 * 1000);
	await utimes(reqPath, oldTime, oldTime);
	await utimes(doneReqPath, oldTime, oldTime);
	await mkdir(path.join(root, "pod-ops-state", "results"), { recursive: true });
	await writeFile(path.join(root, "pod-ops-state", "results", "req-done.txt"), "ok\n", "utf8");

	const verifyPath = path.join(root, "verify-latest.txt");
	await writeFile(verifyPath, "[PASS] 1 service ok\n[FAIL] 9 pod-history timer inactive\n", "utf8");

	const report = await runSentinelScan({
		workDir,
		dshHome,
		verifyReportPath: verifyPath,
		podOpsStateDir: path.join(root, "pod-ops-state"),
		now
	});

	assert.equal(report.status, "critical");
	assert.ok(report.issues.some((i) => i.id.startsWith("memory.secret.")));
	assert.ok(report.issues.some((i) => i.id === "memory.index_overflow"));
	assert.ok(report.issues.some((i) => i.id.startsWith("ledger.error.") && i.count === 3));
	assert.ok(report.issues.some((i) => i.id === "ops.request_stalled" && i.count === 1));
	assert.ok(report.issues.some((i) => i.id === "ops.verify_failed"));

	// 安全底线：报告正文绝不回显原始密钥
	const serialized = JSON.stringify(report) + formatSentinelSummary(report);
	assert.ok(!serialized.includes(rawSecret), "sentinel output must never echo raw secret");

	// 安全边界：拒绝把报告写进 workDir 内部
	await assert.rejects(() => writeSentinelReport(report, path.join(workDir, "sentinel"), workDir), /refusing to write/);

	const savedPath = await writeSentinelReport(report, outDir, workDir);
	assert.ok(existsSync(savedPath));
});

test("sentinel-cli.js exits 0 on healthy workspace and prints JSON", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "pod-sentinel-cli-"));
	const workDir = path.join(root, "work");
	const dshHome = path.join(root, "dsh");
	await mkdir(path.join(workDir, "memory"), { recursive: true });
	await mkdir(path.join(workDir, ".agent-log"), { recursive: true });
	await mkdir(dshHome, { recursive: true });
	await writeFile(path.join(dshHome, "AGENTS.md"), "# rules\n", "utf8");
	await writeFile(path.join(workDir, "memory", "INDEX.md"), "# index\n- clean\n", "utf8");

	const out = execFileSync(process.execPath, [cliPath, "--work-dir", workDir, "--dsh-home", dshHome, "--json"], { encoding: "utf8" });
	const parsed = JSON.parse(out);
	assert.equal(parsed.status, "healthy");
});
