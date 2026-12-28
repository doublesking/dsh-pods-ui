import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	bridgeConfigPath,
	buildBridgeRequest,
	loadBridgeConfig,
	publicBridgeStatus,
	saveBridgeConfig,
	sendBridgeMessage,
	validateWebhookUrl
} from "../lib/im-bridge.js";
import {
	formatBudgetSummary,
	memoryFileNameFromPath,
	parseUnifiedDiff,
	sentinelStatusMeta
} from "../src/workbench-helpers.js";

test("validateWebhookUrl enforces public HTTPS and blocks SSRF targets", () => {
	assert.equal(validateWebhookUrl("https://open.feishu.cn/open-apis/bot/v2/hook/abc123").ok, true);
	assert.equal(validateWebhookUrl("http://open.feishu.cn/hook").ok, false);
	assert.equal(validateWebhookUrl("https://localhost/hook").ok, false);
	assert.equal(validateWebhookUrl("https://127.0.0.1/hook").ok, false);
	assert.equal(validateWebhookUrl("https://169.254.169.254/latest/meta-data").ok, false);
	assert.equal(validateWebhookUrl("https://192.168.1.10/hook").ok, false);
	assert.equal(validateWebhookUrl("https://10.0.0.1/hook").ok, false);
	assert.equal(validateWebhookUrl("https://user:pass@example.com/hook").ok, false);
});

test("saveBridgeConfig stores 0600 and publicBridgeStatus never leaks raw URL or secret", async () => {
	const dshHome = await mkdtemp(path.join(os.tmpdir(), "pod-bridge-"));
	const url = "https://open.feishu.cn/open-apis/bot/v2/hook/super-secret-hook-9876";
	const secret = "my-feishu-sign-secret";

	const saved = await saveBridgeConfig(dshHome, {
		provider: "feishu",
		enabled: true,
		webhookUrl: url,
		secret,
		events: ["sentinel_alert", "manual"]
	});
	assert.equal(saved.ok, true);
	const st = await stat(bridgeConfigPath(dshHome));
	assert.equal(st.mode & 0o777, 0o600);

	const pub = publicBridgeStatus(await loadBridgeConfig(dshHome));
	assert.equal(pub.configured, true);
	assert.equal(pub.enabled, true);
	assert.equal(pub.hasSecret, true);
	assert.ok(!JSON.stringify(pub).includes("super-secret-hook"));
	assert.ok(!JSON.stringify(pub).includes(secret));
});

test("buildBridgeRequest signs Feishu/DingTalk payloads and redacts secrets in outbound text", () => {
	const fakeKey = ["sk", "proj", "11223344556677889900aabbcc"].join("-");
	const feishu = buildBridgeRequest({
		provider: "feishu",
		webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test",
		secret: "sec123",
		title: "巡检简报",
		text: `不要泄露 ${fakeKey}`,
		nowMs: 1700000000000
	});
	assert.equal(feishu.body.msg_type, "text");
	assert.equal(typeof feishu.body.timestamp, "string");
	assert.equal(typeof feishu.body.sign, "string");
	assert.ok(!feishu.body.content.text.includes("11223344556677889900"));

	const ding = buildBridgeRequest({
		provider: "dingtalk",
		webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=abc",
		secret: "SEC123",
		title: "Test",
		text: "hello",
		nowMs: 1700000000000
	});
	assert.match(ding.url, /&timestamp=1700000000000&sign=/);
});

test("sendBridgeMessage handles success and Feishu business error code", async () => {
	const dshHome = await mkdtemp(path.join(os.tmpdir(), "pod-bridge-send-"));
	await saveBridgeConfig(dshHome, {
		provider: "feishu",
		enabled: true,
		webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/valid-hook"
	});

	const okRes = await sendBridgeMessage(dshHome, {
		title: "Hello",
		text: "All good",
		fetchImpl: async () => new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200 })
	});
	assert.equal(okRes.ok, true);

	const errRes = await sendBridgeMessage(dshHome, {
		title: "Hello",
		text: "Bad sign",
		fetchImpl: async () => new Response(JSON.stringify({ code: 19021, msg: "sign match fail" }), { status: 200 })
	});
	assert.equal(errRes.ok, false);
	assert.match(errRes.error, /19021/);
});

test("workbench-helpers pure functions work as expected", () => {
	assert.equal(memoryFileNameFromPath("memory/INDEX.md"), "INDEX.md");
	assert.equal(memoryFileNameFromPath(".agent-log/2026-12-28.md"), null);
	assert.equal(memoryFileNameFromPath("memory/../AGENTS.md"), null);

	const b = formatBudgetSummary({ lines: 180, maxLines: 200, bytes: 10240, maxBytes: 24576, level: "warn" });
	assert.equal(b.tone, "warn");
	assert.equal(b.percent, 90);

	const parsed = parseUnifiedDiff("@@ -1,2 +1,2 @@\n-old\n+new\n ctx");
	assert.deepEqual(parsed.map((x) => x.kind), ["hunk", "del", "add", "ctx"]);
	assert.equal(sentinelStatusMeta("critical").label, "高危告警");
});
