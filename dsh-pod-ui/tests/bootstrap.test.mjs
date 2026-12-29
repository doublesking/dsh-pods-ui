import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { resolvePodConfig } from "../lib/config.js";
import { bootstrapPodWorkspace, extractCompanionName, inspectSetupStatus, isPluginInstalled } from "../lib/bootstrap.js";

test("bootstrapPodWorkspace seeds memory, ledger, global reply style and five modules idempotently", async () => {
	const root = mkdtempSync(path.join(tmpdir(), "pod-bootstrap-"));
	try {
		const workDir = path.join(root, "work");
		const dshHome = path.join(root, ".dsh");
		const cfg = resolvePodConfig({ workDir }, root);

		const first = await bootstrapPodWorkspace({ workDir, dshHome, modules: cfg.modules });
		assert.ok(first.created.length >= 15, `expected seeded files, got ${first.created.length}`);
		assert.equal(existsSync(path.join(dshHome, "AGENTS.md")), true);
		assert.equal(existsSync(path.join(workDir, "memory", "INDEX.md")), true);
		assert.equal(existsSync(path.join(workDir, "memory", "user.md")), true);
		assert.equal(existsSync(path.join(workDir, ".agent-log")), true);
		assert.equal(existsSync(path.join(workDir, "review")), true);
		for (const slug of ["inbox", "todo", "ops", "surf", "radar"]) {
			assert.equal(existsSync(path.join(workDir, "modules", slug, "AGENTS.md")), true, slug);
			assert.equal(existsSync(path.join(workDir, "modules", slug, "AGENTS.local.md")), true, slug);
		}
		// Never contains personal info in bundled templates
		const globalRules = readFileSync(path.join(dshHome, "AGENTS.md"), "utf8");
		assert.ok(Buffer.byteLength(globalRules) < 32768, "global AGENTS.md fits inside default 32 KB budget");
		assert.doesNotMatch(globalRules, /春川|Doubles|podrops|飞牛|komari|xray/);

		// Idempotency: user edits MUST NEVER be overwritten
		writeFileSync(path.join(dshHome, "AGENTS.md"), "# My Custom Rules\n");
		writeFileSync(path.join(workDir, "memory", "user.md"), "# My Custom Profile\n");
		const second = await bootstrapPodWorkspace({ workDir, dshHome, modules: cfg.modules });
		assert.equal(second.created.length, 0);
		assert.equal(readFileSync(path.join(dshHome, "AGENTS.md"), "utf8"), "# My Custom Rules\n");
		assert.equal(readFileSync(path.join(workDir, "memory", "user.md"), "utf8"), "# My Custom Profile\n");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("bootstrapPodWorkspace respects autoSeed: false (creates dirs only, seeds 0 files)", async () => {
	const root = mkdtempSync(path.join(tmpdir(), "pod-bootstrap-off-"));
	try {
		const workDir = path.join(root, "work");
		const dshHome = path.join(root, ".dsh");
		const cfg = resolvePodConfig({ workDir }, root);
		const res = await bootstrapPodWorkspace({ workDir, dshHome, modules: cfg.modules, autoSeed: false });
		assert.equal(res.created.length, 0);
		assert.equal(existsSync(path.join(workDir, "memory")), true);
		assert.equal(existsSync(path.join(workDir, "memory", "INDEX.md")), false);
		assert.equal(existsSync(path.join(dshHome, "AGENTS.md")), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("inspectSetupStatus reports workspace readiness, companionName, and installed prerequisite plugins", async () => {
	const root = mkdtempSync(path.join(tmpdir(), "pod-status-"));
	try {
		const workDir = path.join(root, "work");
		const dshHome = path.join(root, ".dsh");
		const profileDir = path.join(dshHome, "profiles", "web");
		mkdirSync(profileDir, { recursive: true });
		const cfg = resolvePodConfig({ workDir }, root);

		const before = inspectSetupStatus({ workDir, dshHome, profileDir, modules: cfg.modules });
		assert.equal(before.memoryReady, false);
		assert.equal(before.rulesReady, false);
		assert.equal(before.companionName, "星铃");
		assert.equal(before.plugins.email.installed, false);
		assert.equal(before.plugins.authGate.installed, false);

		await bootstrapPodWorkspace({ workDir, dshHome, modules: cfg.modules });
		writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({ dependencies: { "dsh-email": "1.4.1" } }));
		mkdirSync(path.join(profileDir, "node_modules", "dsh-auth-gate"), { recursive: true });
		writeFileSync(path.join(profileDir, "node_modules", "dsh-auth-gate", "package.json"), JSON.stringify({ name: "dsh-auth-gate", version: "0.23.1" }));

		assert.equal(isPluginInstalled(profileDir, "dsh-email"), true);
		assert.equal(isPluginInstalled(profileDir, "dsh-auth-gate"), true);
		const after = inspectSetupStatus({ workDir, dshHome, profileDir, modules: cfg.modules });
		assert.equal(after.memoryReady, true);
		assert.equal(after.ledgerReady, true);
		assert.equal(after.rulesReady, true);
		assert.equal(after.modulesReady, true);
		assert.equal(after.companionName, "星铃");
		assert.equal(after.plugins.email.installed, true);
		assert.equal(after.plugins.authGate.installed, true);

		// Renaming the companion in memory/user.md is picked up immediately
		writeFileSync(path.join(workDir, "memory", "user.md"), "## 基本偏好\n- 称呼：User\n- 我的名字：Pod（星铃）\n");
		const renamed = inspectSetupStatus({ workDir, dshHome, profileDir, modules: cfg.modules });
		assert.equal(renamed.companionName, "Pod");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("extractCompanionName parses custom names and strips parenthetical notes or placeholders", () => {
	assert.equal(extractCompanionName("- 我的名字：Pod（星铃）"), "Pod");
	assert.equal(extractCompanionName("- 助手名字：**阿拉蕾** (原名星铃)"), "阿拉蕾");
	assert.equal(extractCompanionName("- Assistant Name: Nova"), "Nova");
	assert.equal(extractCompanionName("- 助手昵称：待确认"), "星铃");
	assert.equal(extractCompanionName("- 称呼：Alex"), "星铃");
});
