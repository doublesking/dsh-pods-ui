/**
 * Pod 唯一入口 UI，宿主半侧（3.3.0）：
 * 1. 读行配置并经只读路由交给浏览器半侧（exports["./client"]）；
 * 2. 幂等初始化工作区目录、转存文件记忆系统、每日账本、全局回复风格与默认模块准则（只建缺失、绝不覆盖）；
 * 3. 提供开箱就绪状态、记忆治理与 Git 演化、零 LLM 健康巡检 Sentinel、无状态场景预设包与外部 IM 消息桥接路由；
 * 4. 提供调度急停（全局/按模块暂停）、子智能体运行时护栏配置，以及 AES-256-GCM 宿主密文保险箱与代理注入路由。
 */
import { mkdir } from "node:fs/promises";
import os from "node:os";
import {
	POD_BRIDGE_CONFIG_ROUTE,
	POD_BRIDGE_NOTIFY_ROUTE,
	POD_BRIDGE_STATUS_ROUTE,
	POD_BRIDGE_TEST_ROUTE,
	POD_BROWSER_EXEC_ROUTE,
	POD_BROWSER_STATUS_ROUTE,
	POD_CONFIG_ROUTE,
	POD_CONTROL_GUARDRAILS_ROUTE,
	POD_CONTROL_PAUSE_ROUTE,
	POD_CONTROL_STATE_ROUTE,
	POD_ENSURE_DIR_ROUTE,
	POD_MEMORY_ARCHIVE_ROUTE,
	POD_MEMORY_DIFF_ROUTE,
	POD_MEMORY_FILE_ROUTE,
	POD_MEMORY_HISTORY_ROUTE,
	POD_MEMORY_OVERVIEW_ROUTE,
	POD_MEMORY_ROLLBACK_ROUTE,
	POD_MEMORY_SAVE_ROUTE,
	POD_MODULE_TASKS_ROUTE,
	POD_PRESETS_EXPORT_ROUTE,
	POD_PRESETS_IMPORT_ROUTE,
	POD_PRESETS_LIST_ROUTE,
	POD_SECRETS_DISMISS_ROUTE,
	POD_SECRETS_HTTP_ROUTE,
	POD_SECRETS_LIST_ROUTE,
	POD_SECRETS_REQUEST_ROUTE,
	POD_SECRETS_REVOKE_ROUTE,
	POD_SECRETS_SET_ROUTE,
	POD_SENTINEL_ROUTE,
	POD_SETUP_STATUS_ROUTE,
	ensurableDirs,
	resolvePodConfig
} from "./config.js";
import {
	DEFAULT_TEMPLATES_DIR,
	bootstrapPodWorkspace,
	defaultDshHome,
	inspectSetupStatus,
	resolveProfileDir
} from "./bootstrap.js";
import {
	archiveMemoryIndex,
	getMemoryDiff,
	getMemoryHistory,
	getMemoryOverview,
	readMemoryFile,
	rollbackMemoryFile,
	saveMemoryFile
} from "./memory-store.js";
import { formatSentinelSummary, runSentinelScan } from "./sentinel.js";
import { exportPresetPack, importPresetPack, listBuiltinPresets } from "./preset-pack.js";
import { loadBridgeConfig, publicBridgeStatus, saveBridgeConfig, sendBridgeMessage } from "./im-bridge.js";
import { loadControlState, setPauseState, updateGuardrails } from "./control-state.js";
import { installModuleBus, loadModuleTasks } from "./module-bus.js";
import { installApprovalPolicy } from "./approval-policy.js";
import { execBrowserAction, getBrowserStatus } from "./browser-bridge.js";
import {
	createSecretRequest,
	dismissSecretRequest,
	listVaultStatus,
	revokeSecret,
	secretHttpFetch,
	setSecret
} from "./secret-vault.js";

export const name = "dsh-pod-ui";
export const inject = [];

const json = (status, body) => new Response(JSON.stringify(body), {
	status,
	headers: { "content-type": "application/json;charset=utf-8", "cache-control": "no-store" }
});

async function readJsonBody(request) {
	try {
		const data = await request.json();
		return data && typeof data === "object" ? data : {};
	} catch {
		return {};
	}
}

function queryParam(request, key) {
	try {
		return new URL(request.url, "http://localhost").searchParams.get(key);
	} catch {
		return null;
	}
}

function errorResponse(error) {
	const status = typeof error?.status === "number" && error.status >= 400 && error.status < 600 ? error.status : 500;
	return json(status, { ok: false, error: String(error?.message ?? error) });
}

export function podConfigResponse(resolved) {
	return json(200, resolved);
}

export function setupStatusResponse(status) {
	return json(200, status);
}

/** 只建配置里出现过的目录（工作目录、各模块目录），其余一律拒绝。 */
export async function ensureDirResponse(request, resolved, make = mkdir) {
	const body = await readJsonBody(request);
	const dir = body?.dir;
	const target = typeof dir === "string" && dir.length > 1 ? dir.replace(/\/+$/, "") : null;
	if (target === null || !ensurableDirs(resolved).includes(target)) return json(400, { ok: false, error: "dir not allowed" });
	try {
		await make(target, { recursive: true, mode: 0o750 });
	} catch (error) {
		return json(500, { ok: false, error: String(error?.code ?? error?.message ?? error) });
	}
	return json(200, { ok: true, dir: target });
}

export function apply(ctx, config = {}, make = mkdir, seed = bootstrapPodWorkspace) {
	const home = os.homedir();
	const resolved = resolvePodConfig(config, home);
	const dshHome = defaultDshHome(home);
	const profileDir = resolveProfileDir({ moduleUrl: import.meta.url, dshHome });
	const autoSeed = config?.autoSeed !== false;

	for (const dir of ensurableDirs(resolved)) Promise.resolve().then(() => make(dir, { recursive: true, mode: 0o750 })).catch(() => {});
	if (make === mkdir && typeof seed === "function") {
		Promise.resolve()
			.then(() => seed({ workDir: resolved.workDir, dshHome, modules: resolved.modules, templatesDir: DEFAULT_TEMPLATES_DIR, autoSeed }))
			.catch(() => {});
	}

	ctx.inject?.(["connection"], (host) => {
		const register = host.connection?.fetch?.register;
		if (typeof register !== "function") return;
		const add = (path, methods, handler) => register.call(host.connection.fetch, {
			path,
			methods,
			requestBody: "buffered",
			fetch: async (request) => {
				try {
					return await handler(request);
				} catch (error) {
					return errorResponse(error);
				}
			}
		});

		// 基础配置、目录与开箱引导状态
		add(POD_CONFIG_ROUTE, ["GET"], () => podConfigResponse(resolved));
		add(POD_ENSURE_DIR_ROUTE, ["POST"], (request) => ensureDirResponse(request, resolved, make));
		add(POD_SETUP_STATUS_ROUTE, ["GET"], () => setupStatusResponse(inspectSetupStatus({ workDir: resolved.workDir, dshHome, profileDir, modules: resolved.modules })));

		// 记忆治理与 Git 演化
		add(POD_MEMORY_OVERVIEW_ROUTE, ["GET"], async () => json(200, { ok: true, ...(await getMemoryOverview(resolved.workDir)) }));
		add(POD_MEMORY_FILE_ROUTE, ["GET"], async (request) => {
			const name = queryParam(request, "name");
			return json(200, { ok: true, ...(await readMemoryFile(resolved.workDir, name)) });
		});
		add(POD_MEMORY_SAVE_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await saveMemoryFile(resolved.workDir, {
				name: body.name,
				text: body.text,
				expectedHash: body.expectedHash ?? null,
				message: body.message ?? "",
				redact: body.redact !== false
			});
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_MEMORY_HISTORY_ROUTE, ["GET"], async (request) => {
			const name = queryParam(request, "name");
			const limit = queryParam(request, "limit");
			return json(200, { ok: true, ...(await getMemoryHistory(resolved.workDir, { name: name || null, limit })) });
		});
		add(POD_MEMORY_DIFF_ROUTE, ["GET"], async (request) => {
			const commit = queryParam(request, "commit");
			const name = queryParam(request, "name");
			return json(200, { ok: true, ...(await getMemoryDiff(resolved.workDir, { commit, name: name || null })) });
		});
		add(POD_MEMORY_ROLLBACK_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			return json(200, await rollbackMemoryFile(resolved.workDir, { name: body.name, commit: body.commit }));
		});
		add(POD_MEMORY_ARCHIVE_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			return json(200, await archiveMemoryIndex(resolved.workDir, { targetLines: body.targetLines }));
		});

		// 零 LLM 只读健康巡检 Sentinel
		add(POD_SENTINEL_ROUTE, ["GET"], async (request) => {
			const days = Math.max(1, Math.min(30, Number.parseInt(queryParam(request, "days") || "7", 10) || 7));
			const report = await runSentinelScan({
				workDir: resolved.workDir,
				dshHome,
				profileDir,
				modules: resolved.modules,
				ledgerDays: days
			});
			return json(200, { ...report, summaryText: formatSentinelSummary(report) });
		});

		// 无状态场景预设包（列表 / 导出 / 导入预览与落盘）
		add(POD_PRESETS_LIST_ROUTE, ["GET"], async () => json(200, { ok: true, presets: await listBuiltinPresets() }));
		add(POD_PRESETS_EXPORT_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			return json(200, await exportPresetPack({
				workDir: resolved.workDir,
				dshHome,
				modules: resolved.modules,
				title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined,
				description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : undefined,
				includeGlobalAgents: body.includeGlobalAgents !== false
			}));
		});
		add(POD_PRESETS_IMPORT_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await importPresetPack({
				workDir: resolved.workDir,
				dshHome,
				markdown: body.markdown,
				dryRun: body.dryRun !== false,
				overwrite: body.overwrite === true,
				applyGlobalAgents: body.applyGlobalAgents === true
			});
			return json(res.ok ? 200 : 400, res);
		});

		// 外部 IM 消息桥接（飞书/企微/钉钉/Slack/Discord/自定义 Webhook）
		add(POD_BRIDGE_STATUS_ROUTE, ["GET"], async () => json(200, { ok: true, bridge: publicBridgeStatus(await loadBridgeConfig(dshHome)) }));
		add(POD_BRIDGE_CONFIG_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await saveBridgeConfig(dshHome, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_BRIDGE_TEST_ROUTE, ["POST"], async () => {
			const res = await sendBridgeMessage(dshHome, {
				title: "DSH Pod 外部 IM 桥接连通测试",
				text: "收到这条消息说明你的 DSH Pod 外部 IM 桥接配置成功，Sentinel 巡检摘要与通知可以正常送达。",
				allowDisabled: true
			});
			return json(res.status ?? (res.ok ? 200 : 502), res);
		});
		add(POD_BRIDGE_NOTIFY_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			let title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "DSH Pod 通知";
			let text = typeof body.text === "string" ? body.text : "";
			if (body.kind === "sentinel") {
				const report = await runSentinelScan({ workDir: resolved.workDir, dshHome, profileDir, modules: resolved.modules });
				title = "DSH Pod Sentinel 健康巡检简报";
				text = formatSentinelSummary(report);
			}
			if (text.trim() === "") return json(400, { ok: false, error: "通知正文不能为空" });
			const res = await sendBridgeMessage(dshHome, { title, text });
			return json(res.status ?? (res.ok ? 200 : 502), res);
		});

		// 调度急停与子智能体运行时护栏（3.3.0）
		add(POD_CONTROL_STATE_ROUTE, ["GET"], async () => json(200, { ok: true, state: await loadControlState(dshHome) }));
		add(POD_CONTROL_PAUSE_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await setPauseState(dshHome, resolved.workDir, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_CONTROL_GUARDRAILS_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await updateGuardrails(dshHome, resolved.workDir, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});

		// 宿主加密密文保险箱与代理注入（3.3.0，绝不回显明文）
		add(POD_SECRETS_LIST_ROUTE, ["GET"], async () => json(200, { ok: true, ...(await listVaultStatus(dshHome)) }));
		add(POD_SECRETS_SET_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await setSecret(dshHome, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_SECRETS_REVOKE_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await revokeSecret(dshHome, body.id);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_SECRETS_REQUEST_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await createSecretRequest(dshHome, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_SECRETS_DISMISS_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await dismissSecretRequest(dshHome, body.id);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
		add(POD_SECRETS_HTTP_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await secretHttpFetch(dshHome, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});

		// 主会话 ↔ 常驻子模块任务单只读查询（3.3.0）
		add(POD_MODULE_TASKS_ROUTE, ["GET"], async () => json(200, { ok: true, tasks: await loadModuleTasks(resolved.workDir) }));

		// agent-browser 实时分屏状态查询与安全导航桥接（3.3.0）
		add(POD_BROWSER_STATUS_ROUTE, ["GET"], async () => json(200, await getBrowserStatus(resolved)));
		add(POD_BROWSER_EXEC_ROUTE, ["POST"], async (request) => {
			const body = await readJsonBody(request);
			const res = await execBrowserAction(resolved, body);
			return json(res.status ?? (res.ok ? 200 : 400), res);
		});
	});

	// 挂载主会话 ↔ 常驻子模块跨会话派单与回执工具
	installModuleBus(ctx, resolved, { dshHome, makeDir: make });
	// 挂载共享工作区可写目录与低风险只读/工作区操作自动放行策略（保留红线人工确认与完整审计）
	installApprovalPolicy(ctx, resolved, { dshHome, homeDir: home });
}
