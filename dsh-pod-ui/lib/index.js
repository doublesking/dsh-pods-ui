/**
 * Pod 唯一入口 UI，宿主半侧：
 * 1. 读行配置并经只读路由交给浏览器半侧（exports["./client"]）；
 * 2. 幂等初始化工作区目录、转存文件记忆系统、每日账本、全局回复风格与默认模块准则（只建缺失、绝不覆盖）；
 * 3. 提供只读开箱就绪状态路由（检测记忆/准则及前置插件 dsh-email / dsh-auth-gate），供前端新手引导展示。
 */
import { mkdir } from "node:fs/promises";
import os from "node:os";
import {
	POD_CONFIG_ROUTE,
	POD_ENSURE_DIR_ROUTE,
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

export const name = "dsh-pod-ui";
export const inject = [];

const json = (status, body) => new Response(JSON.stringify(body), {
	status,
	headers: { "content-type": "application/json;charset=utf-8", "cache-control": "no-store" }
});

export function podConfigResponse(resolved) {
	return json(200, resolved);
}

export function setupStatusResponse(status) {
	return json(200, status);
}

/** 只建配置里出现过的目录（工作目录、各模块目录），其余一律拒绝。 */
export async function ensureDirResponse(request, resolved, make = mkdir) {
	let dir = null;
	try {
		dir = (await request.json())?.dir;
	} catch {
		// 不是 JSON：按缺参数处理
	}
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
		register.call(host.connection.fetch, {
			path: POD_CONFIG_ROUTE,
			methods: ["GET"],
			requestBody: "buffered",
			fetch: () => podConfigResponse(resolved)
		});
		register.call(host.connection.fetch, {
			path: POD_ENSURE_DIR_ROUTE,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: (request) => ensureDirResponse(request, resolved, make)
		});
		register.call(host.connection.fetch, {
			path: POD_SETUP_STATUS_ROUTE,
			methods: ["GET"],
			requestBody: "buffered",
			fetch: () => setupStatusResponse(inspectSetupStatus({ workDir: resolved.workDir, dshHome, profileDir, modules: resolved.modules }))
		});
	});
}
