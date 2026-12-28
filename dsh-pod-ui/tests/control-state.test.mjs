import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	controlStatePath,
	evaluateStallStatus,
	loadControlState,
	runtimePolicyPath,
	setPauseState,
	updateGuardrails
} from "../lib/control-state.js";
import { collectWaitingItems, isModulePaused } from "../src/workbench-helpers.js";

test("control-state: global and per-module pause persists 0600 and mirrors .pod-runtime-policy.json", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "pod-ctrl-"));
	const dshHome = path.join(root, "dsh");
	const workDir = path.join(root, "work");

	const p1 = await setPauseState(dshHome, workDir, { scope: "module", module: "Surf", paused: true, reason: "额度紧张" });
	assert.equal(p1.ok, true);
	assert.ok(p1.state.pausedModules.surf);
	assert.equal(isModulePaused(p1.state, "Surf"), true);
	assert.equal(isModulePaused(p1.state, "Todo"), false);

	const st = await stat(controlStatePath(dshHome));
	assert.equal(st.mode & 0o777, 0o600);

	const mirror = JSON.parse(await readFile(runtimePolicyPath(workDir), "utf8"));
	assert.equal(mirror.schema, "dsh-pod-runtime-policy/v1");
	assert.deepEqual(mirror.pausedModules, ["surf"]);
	assert.equal(mirror.globalPaused, false);

	const p2 = await setPauseState(dshHome, workDir, { scope: "global", paused: true, reason: "出门休息" });
	assert.equal(p2.ok, true);
	assert.equal(isModulePaused(p2.state, "Todo"), true);

	const bad = await setPauseState(dshHome, workDir, { scope: "module", module: "../evil", paused: true });
	assert.equal(bad.ok, false);
	assert.equal(bad.status, 400);

	const g = await updateGuardrails(dshHome, workDir, { maxStallContinuations: 3, maxIdenticalErrors: 4, untrustedInputDemotion: true });
	assert.equal(g.ok, true);
	const loaded = await loadControlState(dshHome);
	assert.equal(loaded.guardrails.maxStallContinuations, 3);
	assert.equal(loaded.guardrails.maxIdenticalErrors, 4);
});

test("evaluateStallStatus triggers on consecutive no-progress runs or 3 identical errors", () => {
	const ok = evaluateStallStatus([
		{ hadSuccessfulToolCall: false },
		{ hadSuccessfulToolCall: true },
		{ hadSuccessfulToolCall: false }
	]);
	assert.equal(ok.stalled, false);

	const noProg = evaluateStallStatus([
		{ hadSuccessfulToolCall: false },
		{ hadSuccessfulToolCall: false }
	]);
	assert.equal(noProg.stalled, true);
	assert.equal(noProg.code, "no_progress");

	const sameErr = evaluateStallStatus([
		{ hadSuccessfulToolCall: true, errorSignature: "EACCES /etc/shadow" },
		{ hadSuccessfulToolCall: true, errorSignature: "EACCES /etc/shadow" },
		{ hadSuccessfulToolCall: true, errorSignature: "EACCES /etc/shadow" }
	]);
	assert.equal(sameErr.stalled, true);
	assert.equal(sameErr.code, "identical_error");
});

test("collectWaitingItems aggregates session approvals, Muse tasks, and Vault secret requests", () => {
	const byId = {
		"s-main": { id: "s-main", title: "Pod" },
		"s-ops": { id: "s-ops", title: "Ops" },
		"s-child": { id: "s-child", title: "Worker", parentId: "s-ops" }
	};
	const statusMap = new Map([
		["s-main", { pendingInteraction: true }],
		["s-child", { pendingInteraction: true }]
	]);
	const items = collectWaitingItems({
		byId,
		sessionStatusMap: statusMap,
		museTasks: [{ id: "m1", title: "登录验证", status: "awaiting-approval", sessionId: "s-main" }],
		secretRequests: [{ id: "openai-key", label: "OpenAI Key", reason: "用于 Radar", requestedBy: "Radar" }],
		routerId: "s-main"
	});
	assert.equal(items.length, 4);
	assert.ok(items.some((i) => i.kind === "approval" && i.sessionId === "s-main"));
	assert.ok(items.some((i) => i.kind === "approval" && i.sessionId === "s-ops"));
	assert.ok(items.some((i) => i.kind === "muse"));
	assert.ok(items.some((i) => i.kind === "secret" && i.secretId === "openai-key"));
});
