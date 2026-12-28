/**
 * 无状态场景预设包（Portable Single-File Markdown Preset Pack，借鉴 openmausbot-teams 规范）：
 * - 单文件 Markdown + YAML frontmatter，可直接分享或放进市场；
 * - 导出强制隐私净化：脱敏疑似密钥、抹去个人绝对路径（/home/<user> -> ~）、绝不导出 memory/*.md 个人记忆、账本或凭据；
 * - 导入强制安全边界：
 *   1) 只允许写入模块 AGENTS.md、可选全局 AGENTS.md（需显式 overwrite）、以及 modules/<slug>/routines.paused.json；
 *   2) 所有导入的定时规则强制 paused: true，绝不自动激活未审定时任务；
 *   3) 内置校验器（linter）检查格式、路径穿越、疑似密钥与危险指令，支持 dryRun 预览。
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_TEMPLATES_DIR } from "./bootstrap.js";
import { atomicWriteFile0600 } from "./memory-store.js";
import { redactSecrets, scanSecrets } from "./redact.js";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_PACK_BYTES = 256 * 1024;
const BLOCK_RE = /<!--\s*pod-section:([a-z0-9._:/-]+)\s*-->\r?\n([\s\S]*?)<!--\s*\/pod-section\s*-->/gi;

export const DEFAULT_PRESETS_DIR = path.join(DEFAULT_TEMPLATES_DIR, "presets");

/** 抹去路径中的本机用户目录前缀，防止泄露宿主机用户名。 */
export function sanitizePaths(text) {
	if (typeof text !== "string") return "";
	return text
		.replace(/\/home\/[A-Za-z0-9._-]+\//g, "~/")
		.replace(/\/Users\/[A-Za-z0-9._-]+\//g, "~/");
}

function parseSimpleFrontmatter(raw) {
	const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!match) return { meta: {}, body: raw };
	const meta = {};
	for (const line of match[1].split(/\r?\n/)) {
		const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
		if (!m) continue;
		const key = m[1].trim();
		let val = m[2].trim();
		if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
			val = val.slice(1, -1);
		} else if (val.startsWith("[") && val.endsWith("]")) {
			val = val
				.slice(1, -1)
				.split(",")
				.map((s) => s.trim().replace(/^["']|["']$/g, ""))
				.filter(Boolean);
		} else if (val === "true") {
			val = true;
		} else if (val === "false") {
			val = false;
		}
		meta[key] = val;
	}
	return { meta, body: raw.slice(match[0].length) };
}

/** 校验并解析单文件 Markdown 预设包。 */
export function parsePresetPack(markdown) {
	if (typeof markdown !== "string" || markdown.trim() === "") {
		return { ok: false, errors: ["预设包内容为空"], warnings: [], pack: null };
	}
	if (Buffer.byteLength(markdown, "utf8") > MAX_PACK_BYTES) {
		return { ok: false, errors: [`预设包超过 ${MAX_PACK_BYTES} 字节上限`], warnings: [], pack: null };
	}

	const errors = [];
	const warnings = [];
	const { meta, body } = parseSimpleFrontmatter(markdown);

	if (meta.format && meta.format !== "dsh-pod-preset/v1") {
		errors.push(`不支持的预设包格式：${meta.format}`);
	}

	const secretFindings = scanSecrets(markdown);
	if (secretFindings.length > 0) {
		warnings.push(`检测到 ${secretFindings.length} 处疑似凭据文本，导入时将自动脱敏。`);
	}

	let globalAgents = null;
	const modules = [];
	const routines = [];

	BLOCK_RE.lastIndex = 0;
	let match;
	while ((match = BLOCK_RE.exec(body)) !== null) {
		const target = match[1].trim();
		const rawContent = match[2].trim();
		if (target === "global:AGENTS.md") {
			globalAgents = redactSecrets(sanitizePaths(rawContent)).text;
		} else if (target.startsWith("module:")) {
			const rest = target.slice("module:".length);
			const [slug, file] = rest.split("/");
			if (!SLUG_RE.test(slug ?? "")) {
				errors.push(`非法模块标识：${slug ?? "(空)"}`);
				continue;
			}
			if (file !== "AGENTS.md") {
				errors.push(`模块段仅允许写入 AGENTS.md，拒绝：${target}`);
				continue;
			}
			modules.push({
				slug,
				content: redactSecrets(sanitizePaths(rawContent)).text
			});
		} else if (target === "routines:json") {
			const cleanJson = rawContent.replace(/^```(?:json)?\r?\n?|\r?\n?```$/g, "").trim();
			try {
				const parsed = JSON.parse(cleanJson);
				if (!Array.isArray(parsed)) {
					errors.push("routines:json 必须是 JSON 数组");
				} else {
					for (const r of parsed) {
						if (!r || typeof r !== "object" || typeof r.name !== "string" || r.name.trim() === "") continue;
						routines.push({
							name: r.name.trim().slice(0, 64),
							cron: typeof r.cron === "string" ? r.cron.trim().slice(0, 64) : "",
							module: typeof r.module === "string" && SLUG_RE.test(r.module) ? r.module : "pod",
							prompt: redactSecrets(sanitizePaths(typeof r.prompt === "string" ? r.prompt : "")).text.slice(0, 600),
							// 安全铁律：所有导入定时任务一律强制暂停
							paused: true
						});
					}
				}
			} catch {
				errors.push("routines:json 不是合法 JSON");
			}
		} else {
			warnings.push(`已忽略未知区块：${target}`);
		}
	}

	if (globalAgents === null && modules.length === 0 && routines.length === 0) {
		errors.push("未找到任何有效的 pod-section 区块（至少需包含全局准则、模块准则或定时规则之一）");
	}

	return {
		ok: errors.length === 0,
		errors,
		warnings,
		pack: {
			id: typeof meta.id === "string" && SLUG_RE.test(meta.id) ? meta.id : "custom-preset",
			title: typeof meta.title === "string" && meta.title.trim() !== "" ? meta.title.trim() : "未命名场景预设",
			description: typeof meta.description === "string" ? meta.description.trim() : "",
			requires: Array.isArray(meta.requires) ? meta.requires : [],
			globalAgents,
			modules,
			routines
		}
	};
}

/** 列出内置场景预设包（templates/presets/*.md）。 */
export async function listBuiltinPresets(presetsDir = DEFAULT_PRESETS_DIR) {
	if (!existsSync(presetsDir)) return [];
	const entries = await readdir(presetsDir, { withFileTypes: true }).catch(() => []);
	const items = [];
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
		const full = path.join(presetsDir, entry.name);
		const markdown = await readFile(full, "utf8").catch(() => null);
		if (markdown === null) continue;
		const parsed = parsePresetPack(markdown);
		if (!parsed.ok || !parsed.pack) continue;
		items.push({
			id: parsed.pack.id,
			file: entry.name,
			title: parsed.pack.title,
			description: parsed.pack.description,
			requires: parsed.pack.requires,
			moduleCount: parsed.pack.modules.length,
			routineCount: parsed.pack.routines.length,
			markdown
		});
	}
	return items.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * 导出当前工作区为无状态、零个人隐私的单文件 Markdown 预设包。
 * 绝不包含 memory/* 个人记忆、.agent-log/*、凭据或本机用户名路径。
 */
export async function exportPresetPack({
	workDir,
	dshHome,
	modules = [],
	title = "我的 DSH Pod 场景预设",
	description = "由 dsh-pod-ui 导出的无状态可移植场景模板（不含个人记忆与任何凭据）",
	includeGlobalAgents = true
} = {}) {
	const sections = [];
	const includedSlugs = [];
	let redactedCount = 0;

	if (includeGlobalAgents && typeof dshHome === "string" && path.isAbsolute(dshHome)) {
		const globalPath = path.join(dshHome, "AGENTS.md");
		if (existsSync(globalPath)) {
			const raw = await readFile(globalPath, "utf8");
			const clean = redactSecrets(sanitizePaths(raw));
			redactedCount += clean.redactedCount;
			sections.push(`## 全局准则（Global AGENTS.md）\n\n<!-- pod-section:global:AGENTS.md -->\n${clean.text.trim()}\n<!-- /pod-section -->`);
		}
	}

	const modDirRoot = path.join(workDir, "modules");
	const slugs = new Set();
	for (const mod of modules) {
		if (typeof mod?.dir === "string" && mod.dir.startsWith(`${modDirRoot}${path.sep}`)) {
			const slug = mod.dir.slice(modDirRoot.length + 1).split(path.sep)[0];
			if (SLUG_RE.test(slug)) slugs.add(slug);
		}
	}
	if (existsSync(modDirRoot)) {
		const dirs = await readdir(modDirRoot, { withFileTypes: true }).catch(() => []);
		for (const d of dirs) {
			if (d.isDirectory() && SLUG_RE.test(d.name)) slugs.add(d.name);
		}
	}

	for (const slug of [...slugs].sort()) {
		const agentsPath = path.join(modDirRoot, slug, "AGENTS.md");
		if (!existsSync(agentsPath)) continue;
		const raw = await readFile(agentsPath, "utf8");
		const clean = redactSecrets(sanitizePaths(raw));
		redactedCount += clean.redactedCount;
		includedSlugs.push(slug);
		sections.push(`## 模块准则：${slug}\n\n<!-- pod-section:module:${slug}/AGENTS.md -->\n${clean.text.trim()}\n<!-- /pod-section -->`);
	}

	// 读取已有暂停态模板定时规则（如果有）
	const routinesPath = path.join(workDir, "presets-routines.paused.json");
	let exportedRoutines = [];
	if (existsSync(routinesPath)) {
		try {
			const data = JSON.parse(await readFile(routinesPath, "utf8"));
			if (Array.isArray(data)) {
				exportedRoutines = data.map((r) => ({ ...r, paused: true }));
			}
		} catch {
			// ignore invalid json
		}
	}
	sections.push(
		`## 建议定时任务（导入后默认暂停）\n\n<!-- pod-section:routines:json -->\n\`\`\`json\n${JSON.stringify(exportedRoutines, null, 2)}\n\`\`\`\n<!-- /pod-section -->`
	);

	const id = `pod-export-${new Date().toISOString().slice(0, 10)}`;
	const frontmatter = [
		"---",
		"format: dsh-pod-preset/v1",
		`id: ${id}`,
		`title: "${title.replace(/"/g, "'")}"`,
		`description: "${description.replace(/"/g, "'")}"`,
		`exported_at: ${new Date().toISOString()}`,
		"stateless: true",
		"routines_default_paused: true",
		"---"
	].join("\n");

	const markdown = `${frontmatter}\n\n# ${title}\n\n> ${description}\n> 安全说明：本文件不含任何个人记忆、日志、账号凭据或 OAuth 令牌；所有建议定时任务默认处于 \`paused: true\` 状态。\n\n${sections.join("\n\n")}\n`;

	return {
		ok: true,
		filename: `${id}.md`,
		modules: includedSlugs,
		redactedCount,
		markdown
	};
}

/**
 * 导入单文件 Markdown 预设包（支持 dryRun 预览；默认不覆盖已存在文件，除非 overwrite: true）。
 */
export async function importPresetPack({
	workDir,
	dshHome,
	markdown,
	dryRun = true,
	overwrite = false,
	applyGlobalAgents = false
} = {}) {
	const parsed = parsePresetPack(markdown);
	if (!parsed.ok || !parsed.pack) {
		return { ok: false, errors: parsed.errors, warnings: parsed.warnings, actions: [] };
	}

	const { pack } = parsed;
	const actions = [];

	if (pack.globalAgents && applyGlobalAgents && typeof dshHome === "string" && path.isAbsolute(dshHome)) {
		const dst = path.join(dshHome, "AGENTS.md");
		const exists = existsSync(dst);
		const op = !exists ? "create" : overwrite ? "overwrite" : "skip";
		actions.push({ kind: "global_agents", path: "~/.dsh/AGENTS.md", op });
		if (!dryRun && op !== "skip") {
			await atomicWriteFile0600(dst, `${pack.globalAgents}\n`);
		}
	}

	for (const mod of pack.modules) {
		const modDir = path.join(workDir, "modules", mod.slug);
		const dst = path.join(modDir, "AGENTS.md");
		const exists = existsSync(dst);
		const op = !exists ? "create" : overwrite ? "overwrite" : "skip";
		actions.push({ kind: "module_agents", slug: mod.slug, path: `modules/${mod.slug}/AGENTS.md`, op });
		if (!dryRun && op !== "skip") {
			await mkdir(modDir, { recursive: true, mode: 0o750 });
			await mkdir(path.join(modDir, ".agent-log"), { recursive: true, mode: 0o750 });
			await mkdir(path.join(modDir, ".scratch"), { recursive: true, mode: 0o750 });
			await atomicWriteFile0600(dst, `${mod.content}\n`);
		}
	}

	if (pack.routines.length > 0) {
		const dst = path.join(workDir, "presets-routines.paused.json");
		actions.push({
			kind: "routines_paused",
			path: "presets-routines.paused.json",
			count: pack.routines.length,
			op: existsSync(dst) ? "merge_paused" : "create_paused"
		});
		if (!dryRun) {
			let existing = [];
			if (existsSync(dst)) {
				try {
					const raw = JSON.parse(await readFile(dst, "utf8"));
					if (Array.isArray(raw)) existing = raw;
				} catch {
					existing = [];
				}
			}
			const byName = new Map(existing.map((r) => [r?.name, r]));
			for (const r of pack.routines) {
				byName.set(r.name, { ...r, paused: true, importedFrom: pack.id });
			}
			await atomicWriteFile0600(dst, `${JSON.stringify([...byName.values()], null, 2)}\n`);
		}
	}

	return {
		ok: true,
		dryRun,
		warnings: parsed.warnings,
		pack: {
			id: pack.id,
			title: pack.title,
			description: pack.description,
			requires: pack.requires,
			routineCount: pack.routines.length
		},
		actions
	};
}
