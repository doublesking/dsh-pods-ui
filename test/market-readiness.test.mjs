import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const uiDir = join(root, "dsh-pod-ui");
const pkg = JSON.parse(readFileSync(join(uiDir, "package.json"), "utf8"));

test("dsh-pod-ui package.json is publishable to npm and DSH plugin market", () => {
	assert.notEqual(pkg.private, true, "public market package must not set private: true");
	assert.equal(pkg.license, "MIT");
	assert.equal(pkg.publishConfig?.access, "public");
	assert.equal(pkg.icon, "./icon.svg");
	assert.equal(pkg.dsh?.icon, "./icon.svg");
	assert.equal(pkg.exports?.["./locale/en.json"], "./locale/en.json");
	assert.equal(pkg.exports?.["./locale/zh.json"], "./locale/zh.json");
	assert.ok(existsSync(join(uiDir, "LICENSE")));
	assert.ok(statSync(join(uiDir, "icon.svg")).size <= 32 * 1024, "icon.svg must fit within 32 KiB inline icon budget");
});

test("dsh-pod-ui locale files declare bilingual metadata and valid in-package detail documents", () => {
	for (const lang of ["en", "zh"]) {
		const locPath = join(uiDir, "locale", `${lang}.json`);
		assert.ok(existsSync(locPath), `locale/${lang}.json exists`);
		const data = JSON.parse(readFileSync(locPath, "utf8"));
		assert.equal(typeof data?.meta?.title, "string");
		assert.ok(data.meta.title.trim().length > 0);
		assert.equal(typeof data?.meta?.description, "string");
		assert.ok(data.meta.description.trim().length > 0);
		const detail = data?.meta?.detail;
		assert.equal(typeof detail, "string");
		assert.ok(!detail.includes("..") && !detail.startsWith("/"), `${lang} detail path stays inside package`);
		assert.ok(existsSync(join(uiDir, detail)), `${detail} exists`);
	}
});

test("dsh-pod-ui README images stay inside the package root (no broken .. paths in DSH market)", () => {
	for (const doc of ["README.md", "README.zh.md"]) {
		const text = readFileSync(join(uiDir, doc), "utf8");
		const images = [...text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
		assert.ok(images.length > 0, `${doc} includes at least one screenshot`);
		for (const target of images) {
			assert.ok(!/^https?:\/\//i.test(target), `${doc} image ${target} should be bundled locally`);
			assert.ok(!target.includes(".."), `${doc} image ${target} must not escape package root`);
			const resolved = resolve(uiDir, target);
			assert.ok(resolved.startsWith(uiDir + "/"), `${target} resolves inside package`);
			assert.ok(existsSync(resolved), `${target} exists inside package`);
		}
	}
});

test("npm pack --dry-run produces a clean self-contained tarball without private data", () => {
	const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: uiDir, encoding: "utf8" });
	const parsed = JSON.parse(out);
	const report = Array.isArray(parsed) ? parsed[0] : (parsed[pkg.name] ?? Object.values(parsed)[0]);
	assert.ok(report && Array.isArray(report.files), "npm pack --json must return file list");
	const paths = new Set(report.files.map((f) => f.path));
	for (const required of [
		"package.json",
		"LICENSE",
		"icon.svg",
		"cordis.patch.yml",
		"README.md",
		"README.zh.md",
		"CHANGELOG.md",
		"lib/index.js",
		"lib/config.js",
		"lib/bootstrap.js",
		"lib/client.js",
		"templates/global/AGENTS.md",
		"templates/memory/INDEX.md",
		"templates/modules/inbox/AGENTS.md",
		"locale/en.json",
		"locale/zh.json",
		"assets/screenshots/xingling-main-light.png",
		"assets/screenshots/xingling-main-dark.png"
	]) {
		assert.ok(paths.has(required), `tarball must include ${required}`);
	}
	for (const p of paths) {
		assert.ok(!p.startsWith("tests/") && !p.startsWith("src/") && !p.startsWith("tools/") && !p.startsWith("assets-src/"), `tarball must not include dev file ${p}`);
	}
	const built = readFileSync(join(uiDir, "lib/client.js"), "utf8");
	assert.doesNotMatch(built, /\/home\/opc\b|\/Users\/|BEGIN [A-Z ]*PRIVATE KEY/);
	assert.match(built, /Pod User/);
	for (const doc of ["README.md", "README.zh.md"]) {
		const md = readFileSync(join(uiDir, doc), "utf8");
		assert.match(md, /dsh-email/, `${doc} must document dsh-email prerequisite`);
		assert.match(md, /dsh-auth-gate/, `${doc} must document dsh-auth-gate prerequisite`);
	}
});

test("market-index-entry.example.json matches current version and format-1 structure", () => {
	const index = JSON.parse(readFileSync(join(root, "deploy/market/market-index-entry.example.json"), "utf8"));
	assert.equal(index.format, 1);
	assert.equal(index.plugins.length, 1);
	assert.equal(index.plugins[0].name, pkg.name);
	assert.equal(index.plugins[0].versions[0].version, pkg.version);
	assert.equal(index.plugins[0].versions[0].engines.dsh, pkg.engines.dsh);
});
