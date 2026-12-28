import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { maskWebhookUrl, redactSecrets, scanSecrets } from "../lib/redact.js";
import {
	archiveMemoryIndex,
	computeMemoryBudget,
	getMemoryDiff,
	getMemoryHistory,
	getMemoryOverview,
	readMemoryFile,
	rollbackMemoryFile,
	saveMemoryFile
} from "../lib/memory-store.js";

test("redactSecrets masks common keys and ignores placeholders", () => {
	const fakeApiKey = ["sk", "proj", "1234567890abcdefghij123456"].join("-");
	const fakeGh = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1L2"}`;
	const fakePem = ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEFA", "-----END PRIVATE KEY-----"].join("\n");
	const sample = [
		`openai=${fakeApiKey}`,
		`token: ${fakeGh}`,
		`password: MySuperSecretPass99`,
		`api_key: <REDACTED>`,
		`secret: $MY_SECRET_ENV`,
		fakePem
	].join("\n");

	const res = redactSecrets(sample);
	assert.equal(res.redactedCount, 4);
	assert.doesNotMatch(res.text, /1234567890abcdefghij/);
	assert.doesNotMatch(res.text, /A1b2C3d4E5f6G7h8I9j0/);
	assert.doesNotMatch(res.text, /MySuperSecretPass99/);
	assert.doesNotMatch(res.text, /MIIEvQIBADANBg/);
	assert.match(res.text, /«redacted \d+ chars»/);
	assert.match(res.text, /api_key: <REDACTED>/);
	assert.match(res.text, /secret: \$MY_SECRET_ENV/);

	const findings = scanSecrets(sample);
	assert.equal(findings.length, 4);
	assert.ok(!JSON.stringify(findings).includes("MySuperSecretPass99"));
	assert.match(maskWebhookUrl("https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456"), /open\.feishu\.cn.*••••3456$/);
});

test("computeMemoryBudget detects ok, warn, and over states", () => {
	assert.equal(computeMemoryBudget("a\nb\nc").level, "ok");
	const warnText = Array.from({ length: 170 }, (_, i) => `- line ${i}`).join("\n");
	assert.equal(computeMemoryBudget(warnText).level, "warn");
	const overText = Array.from({ length: 215 }, (_, i) => `- line ${i}`).join("\n");
	const over = computeMemoryBudget(overText);
	assert.equal(over.level, "over");
	assert.equal(over.truncatedLines, 15);
});

test("memory-store: 0600 save, secret redaction, optimistic lock conflict, git diff & rollback", async () => {
	const workDir = await mkdtemp(path.join(os.tmpdir(), "pod-mem-"));
	const fakeKey = ["sk", "ant", "test", "abcdefghijklmnopqrstuvwxyz0123"].join("-");

	// 1. 首次保存（自动脱敏 + 0600 权限）
	const s1 = await saveMemoryFile(workDir, {
		name: "INDEX.md",
		text: `# 记忆索引\n- 初始条目\n- secret=${fakeKey}\n`,
		message: "init index"
	});
	assert.equal(s1.ok, true);
	assert.equal(s1.redactedCount, 1);
	assert.doesNotMatch(s1.text, /abcdefghijklmnopqrstuvwxyz0123/);
	const st = await stat(path.join(workDir, "memory", "INDEX.md"));
	assert.equal(st.mode & 0o777, 0o600);

	// 2. 模拟 Agent 在后台改写文件，用户持旧 hash 保存必须返回 409 Conflict
	await writeFile(path.join(workDir, "memory", "INDEX.md"), "# 记忆索引\n- Agent 新写入的内容\n", "utf8");
	const conflict = await saveMemoryFile(workDir, {
		name: "INDEX.md",
		text: "# 记忆索引\n- 用户的旧草稿\n",
		expectedHash: s1.hash
	});
	assert.equal(conflict.ok, false);
	assert.equal(conflict.status, 409);
	assert.equal(conflict.conflict, true);
	assert.match(conflict.currentText, /Agent 新写入的内容/);

	// 3. 用最新 hash 保存，并检查 Git 演化历史与 Diff
	const s2 = await saveMemoryFile(workDir, {
		name: "INDEX.md",
		text: "# 记忆索引\n- Agent 新写入的内容\n- 用户补充条目\n",
		expectedHash: conflict.currentHash,
		message: "add user note"
	});
	assert.equal(s2.ok, true);

	const hist = await getMemoryHistory(workDir, { name: "INDEX.md" });
	assert.equal(hist.gitAvailable, true);
	assert.ok(hist.commits.length >= 2);

	const diff = await getMemoryDiff(workDir, { commit: hist.commits[0].hash, name: "INDEX.md" });
	assert.match(diff.diff, /\+.*用户补充条目/);

	// 4. 回滚到最早一次提交，确认内容还原且不破坏历史
	const oldest = hist.commits[hist.commits.length - 1];
	const rb = await rollbackMemoryFile(workDir, { name: "INDEX.md", commit: oldest.hash });
	assert.equal(rb.ok, true);
	assert.match(rb.text, /初始条目/);
	const afterHist = await getMemoryHistory(workDir, { name: "INDEX.md" });
	assert.ok(afterHist.commits.length > hist.commits.length);

	// 5. 安全边界：拒绝路径穿越与软链接
	await assert.rejects(() => readMemoryFile(workDir, "../AGENTS.md"), /invalid memory file name/);
	const outside = path.join(workDir, "outside.md");
	await writeFile(outside, "secret", "utf8");
	await symlink(outside, path.join(workDir, "memory", "link.md"));
	await assert.rejects(() => readMemoryFile(workDir, "link.md"), /symlinks/);

	const overview = await getMemoryOverview(workDir);
	assert.ok(overview.files.some((f) => f.name === "INDEX.md"));
	assert.ok(!overview.files.some((f) => f.name === "link.md"));
});

test("archiveMemoryIndex writes archive.md first and trims INDEX.md below budget", async () => {
	const workDir = await mkdtemp(path.join(os.tmpdir(), "pod-arch-"));
	const lines = ["# 记忆索引", ""];
	for (let i = 1; i <= 215; i++) {
		lines.push(`- 2026-01-${String((i % 28) + 1).padStart(2, "0")} 条目 #${i}`);
	}
	await saveMemoryFile(workDir, { name: "INDEX.md", text: `${lines.join("\n")}\n` });

	const res = await archiveMemoryIndex(workDir, { targetLines: 150 });
	assert.equal(res.ok, true);
	assert.ok(res.movedCount >= 60);
	assert.ok(res.budget.lines <= 155);
	const archiveText = await readFile(path.join(workDir, "memory", "archive.md"), "utf8");
	assert.match(archiveText, /archived 20\d\d-\d\d-\d\d/);
});
