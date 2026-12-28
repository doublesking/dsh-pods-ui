import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exportPresetPack, importPresetPack, listBuiltinPresets, parsePresetPack } from "../lib/preset-pack.js";

test("listBuiltinPresets loads all 3 bundled starter preset packs", async () => {
	const list = await listBuiltinPresets();
	assert.equal(list.length, 3);
	const ids = list.map((p) => p.id).sort();
	assert.deepEqual(ids, ["ops-guardian", "personal-assistant", "tech-radar"]);
});

test("exportPresetPack strips personal paths, redacts secrets, and excludes memory/logs", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "pod-preset-exp-"));
	const workDir = path.join(root, "work");
	const dshHome = path.join(root, "dsh");
	await mkdir(path.join(workDir, "memory"), { recursive: true });
	await mkdir(path.join(workDir, ".agent-log"), { recursive: true });
	await mkdir(path.join(workDir, "modules", "todo"), { recursive: true });
	await mkdir(dshHome, { recursive: true });

	const fakeSecret = ["sk", "proj", "99887766554433221100abcdef"].join("-");
	await writeFile(path.join(dshHome, "AGENTS.md"), `# Global\nDir: /home/doubles/work\nKey: ${fakeSecret}\n`, "utf8");
	await writeFile(path.join(workDir, "modules", "todo", "AGENTS.md"), "# Todo Rules\nKeep /home/opc/work clean.\n", "utf8");
	await writeFile(path.join(workDir, "memory", "user.md"), "PERSONAL_MEMORY_SHOULD_NEVER_EXPORT\n", "utf8");
	await writeFile(path.join(workDir, ".agent-log", "2026-12-28.md"), "PERSONAL_LEDGER_SHOULD_NEVER_EXPORT\n", "utf8");

	const exported = await exportPresetPack({ workDir, dshHome });
	assert.equal(exported.ok, true);
	assert.equal(exported.redactedCount, 1);
	assert.ok(!exported.markdown.includes("PERSONAL_MEMORY_SHOULD_NEVER_EXPORT"));
	assert.ok(!exported.markdown.includes("PERSONAL_LEDGER_SHOULD_NEVER_EXPORT"));
	assert.ok(!exported.markdown.includes("99887766554433221100"));
	assert.ok(!exported.markdown.includes("/home/doubles/"));
	assert.ok(!exported.markdown.includes("/home/opc/"));
	assert.match(exported.markdown, /~\/work/);
});

test("importPresetPack forces paused routines, supports dryRun, and blocks unsafe targets", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "pod-preset-imp-"));
	const workDir = path.join(root, "work");
	const dshHome = path.join(root, "dsh");
	await mkdir(workDir, { recursive: true });
	await mkdir(dshHome, { recursive: true });

	const badPack = `---\nformat: dsh-pod-preset/v1\n---\n<!-- pod-section:module:../evil/AGENTS.md -->\nhack\n<!-- /pod-section -->`;
	const bad = parsePresetPack(badPack);
	assert.equal(bad.ok, false);

	const goodPack = [
		"---",
		"format: dsh-pod-preset/v1",
		"id: sample-team",
		"title: 示例套件",
		"---",
		"<!-- pod-section:module:radar/AGENTS.md -->",
		"# Radar Sample",
		"<!-- /pod-section -->",
		"<!-- pod-section:routines:json -->",
		"```json",
		'[{"name":"daily-radar","cron":"0 9 * * *","module":"radar","prompt":"hi","paused":false}]',
		"```",
		"<!-- /pod-section -->"
	].join("\n");

	const dry = await importPresetPack({ workDir, dshHome, markdown: goodPack, dryRun: true });
	assert.equal(dry.ok, true);
	assert.equal(existsSync(path.join(workDir, "modules", "radar", "AGENTS.md")), false);

	const applied = await importPresetPack({ workDir, dshHome, markdown: goodPack, dryRun: false });
	assert.equal(applied.ok, true);
	assert.equal(existsSync(path.join(workDir, "modules", "radar", "AGENTS.md")), true);

	const routines = JSON.parse(await readFile(path.join(workDir, "presets-routines.paused.json"), "utf8"));
	assert.equal(routines.length, 1);
	assert.equal(routines[0].paused, true, "imported routines must always be forced paused");
});
