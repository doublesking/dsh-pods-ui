import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePodConfig } from "../lib/config.js";
import { setPauseState } from "../lib/control-state.js";
import {
	MODULE_TASKS_REL_PATH,
	createModuleBus,
	installModuleBus,
	loadModuleTasks
} from "../lib/module-bus.js";

function makeTempFixture() {
	const root = mkdtempSync(path.join(os.tmpdir(), "dsh-pod-bus-"));
	const home = path.join(root, "home");
	const dshHome = path.join(home, ".dsh");
	const resolved = resolvePodConfig({}, home);
	return { root, home, dshHome, resolved };
}

function makeExec({ id, cwd, origin = "user" }) {
	return {
		signal: new AbortController().signal,
		agent: {
			session: {
				id,
				header: { cwd, origin }
			}
		}
	};
}

function makeFakeHost({ items = [], pinnedIds = [], archivedIds = [], promptErrorOn = null } = {}) {
	const sessions = [...items];
	const pinned = [...pinnedIds];
	const archived = [...archivedIds];
	const prompts = [];
	const createdWorkspaces = [];
	const renamed = [];
	let seq = 1;

	const sessionController = {
		async list(_args, signal) {
			signal?.throwIfAborted?.();
			return { items: [...sessions] };
		},
		async create(input) {
			const sessionId = `sess-created-${seq++}`;
			sessions.push({
				sessionId,
				cwd: input.cwd ?? createdWorkspaces.find((w) => w.workspaceId === input.workspaceId)?.path ?? "",
				origin: "user",
				blank: true,
				updatedAt: Date.now()
			});
			return { sessionId };
		},
		async rename({ sessionId, title }) {
			renamed.push({ sessionId, title });
			const hit = sessions.find((s) => s.sessionId === sessionId);
			if (hit) hit.projections = { values: { title } };
		},
		async prompt(payload, signal) {
			signal?.throwIfAborted?.();
			if (typeof promptErrorOn === "function" && promptErrorOn(payload)) {
				throw new Error("simulated prompt delivery error");
			}
			prompts.push(payload);
			return { ok: true };
		}
	};

	const workspaceController = {
		async create({ path: wsPath }) {
			const workspaceId = `ws-${createdWorkspaces.length + 1}`;
			const entry = { workspaceId, path: wsPath };
			createdWorkspaces.push(entry);
			return { workspace: entry };
		},
		async pinSession({ sessionId }) {
			if (!pinned.includes(sessionId)) pinned.push(sessionId);
		}
	};

	const workspaceRegistry = {
		get pinnedSessionIds() { return pinned; },
		get archivedSessionIds() { return archived; }
	};

	return { sessionController, workspaceController, workspaceRegistry, sessions, pinned, prompts, createdWorkspaces, renamed };
}

test("dispatchModule 复用已有置顶模块会话、落盘 0600 并投递结构化派单", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const host = makeFakeHost({
		items: [
			{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100, projections: { values: { title: "Pod" } } },
			{ sessionId: "ops-old", cwd: opsMod.dir, origin: "user", updatedAt: 50 },
			{ sessionId: "ops-pinned", cwd: opsMod.dir, origin: "user", updatedAt: 10, projections: { values: { title: "Ops" } } }
		],
		pinnedIds: ["main-1", "ops-pinned"]
	});

	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	const res = await bus.dispatchModule({
		module: "Ops",
		title: "检查磁盘与服务状态",
		task: "检查根目录磁盘余量与 dsh-web 用户服务运行状态",
		expectedOutput: "给出磁盘占用与服务状态摘要"
	}, makeExec({ id: "main-1", cwd: resolved.workDir }));

	assert.equal(res.ok, true);
	assert.equal(res.module, "Ops");
	assert.equal(res.targetSessionId, "ops-pinned");
	assert.equal(res.createdSession, false);
	assert.equal(res.status, "queued");
	assert.equal(host.prompts.length, 1);
	assert.equal(host.prompts[0].sessionId, "ops-pinned");
	assert.equal(host.prompts[0].mode, "queue");
	assert.match(host.prompts[0].content[0].text, new RegExp(`taskId: ${res.taskId}`));
	assert.match(host.prompts[0].content[0].text, /pod_report_main/);

	const storeFile = path.join(resolved.workDir, MODULE_TASKS_REL_PATH);
	assert.equal(existsSync(storeFile), true);
	assert.equal(statSync(storeFile).mode & 0o777, 0o600);

	const persisted = await loadModuleTasks(resolved.workDir);
	assert.equal(persisted.length, 1);
	assert.equal(persisted[0].taskId, res.taskId);
	assert.equal(persisted[0].status, "queued");
});

test("dispatchModule 在目标模块无常驻会话时自动建目录、建会话、改名并置顶，并支持中文模块说明匹配", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const todoMod = resolved.modules.find((m) => m.name === "Todo");
	const host = makeFakeHost({
		items: [{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100 }],
		pinnedIds: ["main-1"]
	});

	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	const res = await bus.dispatchModule({
		module: todoMod.desc,
		task: "新增一条待办：明天上午 10 点复查备份脚本"
	}, makeExec({ id: "main-1", cwd: resolved.workDir }));

	assert.equal(res.module, "Todo");
	assert.equal(res.createdSession, true);
	assert.equal(existsSync(todoMod.dir), true);
	assert.equal(host.createdWorkspaces.length, 1);
	assert.equal(host.createdWorkspaces[0].path, todoMod.dir);
	assert.deepEqual(host.renamed, [{ sessionId: res.targetSessionId, title: "Todo" }]);
	assert.ok(host.pinned.includes(res.targetSessionId));
	assert.equal(host.prompts.length, 1);
	assert.equal(host.prompts[0].sessionId, res.targetSessionId);
});

test("防套娃：子模块和子智能体调用 dispatchModule 一律被拒", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const host = makeFakeHost();
	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController
	});

	await assert.rejects(
		() => bus.dispatchModule({ module: "Todo", task: "帮忙记一条" }, makeExec({ id: "ops-1", cwd: opsMod.dir })),
		/不能互相派单/
	);

	await assert.rejects(
		() => bus.dispatchModule({ module: "Ops", task: "检查磁盘" }, makeExec({ id: "sub-1", cwd: resolved.workDir, origin: "subagent" })),
		/子智能体不能直接向常驻子模块派单/
	);

	assert.equal(host.prompts.length, 0);
});

test("急停护栏：全局暂停或目标模块暂停时拒绝派单，未暂停模块不受影响", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const host = makeFakeHost({
		items: [{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100 }]
	});
	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	await setPauseState(dshHome, resolved.workDir, { scope: "module", module: "ops", paused: true, reason: "维护中" });
	await assert.rejects(
		() => bus.dispatchModule({ module: "Ops", task: "巡检" }, makeExec({ id: "main-1", cwd: resolved.workDir })),
		/处于暂停状态/
	);

	const todoRes = await bus.dispatchModule({ module: "Todo", task: "查看今日待办" }, makeExec({ id: "main-1", cwd: resolved.workDir }));
	assert.equal(todoRes.ok, true);

	await setPauseState(dshHome, resolved.workDir, { scope: "global", paused: true, reason: "全局维护" });
	await assert.rejects(
		() => bus.dispatchModule({ module: "Todo", task: "再查一次" }, makeExec({ id: "main-1", cwd: resolved.workDir })),
		/全局急停已开启/
	);
});

test("reportMain 正常交卷、自动唤醒主会话，并拦截重复交卷、主会话自交与跨模块代交", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const todoMod = resolved.modules.find((m) => m.name === "Todo");
	const host = makeFakeHost({
		items: [
			{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100, projections: { values: { title: "Pod" } } },
			{ sessionId: "ops-1", cwd: opsMod.dir, origin: "user", updatedAt: 90, projections: { values: { title: "Ops" } } }
		],
		pinnedIds: ["main-1", "ops-1"]
	});

	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	const dispatched = await bus.dispatchModule({
		module: "Ops",
		title: "体检服务",
		task: "查 dsh-web 状态"
	}, makeExec({ id: "main-1", cwd: resolved.workDir }));

	// 主会话不可自交
	await assert.rejects(
		() => bus.reportMain({ taskId: dispatched.taskId, status: "completed", summary: "自交" }, makeExec({ id: "main-1", cwd: resolved.workDir })),
		/主会话不需要调用/
	);

	// 另一个模块不可代交
	await assert.rejects(
		() => bus.reportMain({ taskId: dispatched.taskId, status: "completed", summary: "代交" }, makeExec({ id: "todo-1", cwd: todoMod.dir })),
		/无权代交卷/
	);

	// Ops 正常交卷
	const reported = await bus.reportMain({
		taskId: dispatched.taskId,
		status: "needs_decision",
		summary: "磁盘剩余 12G，dsh-web 运行正常，但发现旧日志占 1.8G",
		artifactPath: "~/work/modules/ops/report.md",
		needsDecision: "是否清理 30 天前的历史压缩日志",
		recommendedOption: "保留最近 14 天，清理其余 1.4G"
	}, makeExec({ id: "ops-1", cwd: opsMod.dir }));

	assert.equal(reported.ok, true);
	assert.equal(reported.status, "needs_decision");
	assert.equal(reported.deliveredToMain, true);
	assert.equal(reported.mainSessionId, "main-1");
	assert.equal(host.prompts.length, 2);
	assert.equal(host.prompts[1].sessionId, "main-1");
	assert.match(host.prompts[1].content[0].text, /\[模块任务回执/);
	assert.match(host.prompts[1].content[0].text, /需要用户拍板：是否清理 30 天前的历史压缩日志/);
	assert.match(host.prompts[1].content[0].text, /建议方案：保留最近 14 天/);

	// 幂等防重复交卷
	await assert.rejects(
		() => bus.reportMain({ taskId: dispatched.taskId, status: "completed", summary: "重复交" }, makeExec({ id: "ops-1", cwd: opsMod.dir })),
		/无需重复回传/
	);
});

test("reportMain 支持 replyToMain=false 静默留档，且唤醒主会话失败时仍保留落盘记录", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const host = makeFakeHost({
		items: [
			{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100 },
			{ sessionId: "ops-1", cwd: opsMod.dir, origin: "user", updatedAt: 90 }
		],
		pinnedIds: ["main-1", "ops-1"],
		promptErrorOn: (payload) => payload.sessionId === "main-1"
	});

	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	const silent = await bus.dispatchModule({
		module: "Ops",
		task: "后台巡检不打扰",
		replyToMain: false
	}, makeExec({ id: "main-1", cwd: resolved.workDir }));

	const silentReport = await bus.reportMain({
		taskId: silent.taskId,
		status: "completed",
		summary: "已归档"
	}, makeExec({ id: "ops-1", cwd: opsMod.dir }));
	assert.equal(silentReport.deliveredToMain, false);
	assert.equal(silentReport.deliveryError, undefined);

	const loud = await bus.dispatchModule({
		module: "Ops",
		task: "巡检并汇报"
	}, makeExec({ id: "main-1", cwd: resolved.workDir }));

	const failedDelivery = await bus.reportMain({
		taskId: loud.taskId,
		status: "completed",
		summary: "巡检通过"
	}, makeExec({ id: "ops-1", cwd: opsMod.dir }));
	assert.equal(failedDelivery.ok, true);
	assert.equal(failedDelivery.deliveredToMain, false);
	assert.match(failedDelivery.deliveryError, /simulated prompt delivery error/);

	const persisted = await loadModuleTasks(resolved.workDir);
	const hit = persisted.find((x) => x.taskId === loud.taskId);
	assert.equal(hit.status, "completed");
	assert.equal(hit.report.summary, "巡检通过");
});

test("listTasks 支持按 module、status 与 limit 过滤", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const host = makeFakeHost({
		items: [
			{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100 },
			{ sessionId: "ops-1", cwd: opsMod.dir, origin: "user", updatedAt: 90 }
		],
		pinnedIds: ["main-1", "ops-1"]
	});

	let tick = 1700000000000;
	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry,
		now: () => new Date(tick += 1000)
	});

	const t1 = await bus.dispatchModule({ module: "Ops", task: "任务一" }, makeExec({ id: "main-1", cwd: resolved.workDir }));
	await bus.dispatchModule({ module: "Todo", task: "任务二" }, makeExec({ id: "main-1", cwd: resolved.workDir }));
	await bus.reportMain({ taskId: t1.taskId, status: "completed", summary: "搞定" }, makeExec({ id: "ops-1", cwd: opsMod.dir }));

	const all = await bus.listTasks({});
	assert.equal(all.count, 2);

	const onlyOps = await bus.listTasks({ module: "ops" });
	assert.equal(onlyOps.count, 1);
	assert.equal(onlyOps.tasks[0].status, "completed");

	const onlyQueued = await bus.listTasks({ status: "queued" });
	assert.equal(onlyQueued.count, 1);
	assert.equal(onlyQueued.tasks[0].module, "Todo");

	const limited = await bus.listTasks({ limit: 1 });
	assert.equal(limited.count, 1);
});

test("installModuleBus 注册三个工具、支持 dispose 卸载，缺少宿主服务时静默跳过", () => {
	const { root, dshHome, resolved } = makeTempFixture();
	try {
		// 缺少 inject 时静默跳过
		installModuleBus({}, resolved, { dshHome });

		const registered = [];
		const disposed = [];
		let disposeHandler = null;
		const host = {
			tools: {
				register(def) {
					registered.push(def.name);
					return () => disposed.push(def.name);
				}
			},
			sessionController: makeFakeHost().sessionController,
			on(event, fn) {
				if (event === "dispose") disposeHandler = fn;
			},
			logger: { info() {} }
		};
		const ctx = {
			inject(deps, cb) {
				assert.deepEqual(deps, ["tools", "sessionController"]);
				cb(host);
			}
		};

		installModuleBus(ctx, resolved, { dshHome });
		assert.deepEqual(registered, ["pod_dispatch_module", "pod_report_main", "pod_request_main", "pod_list_module_tasks"]);
		assert.equal(typeof disposeHandler, "function");

		disposeHandler();
		assert.deepEqual(disposed, ["pod_dispatch_module", "pod_report_main", "pod_request_main", "pod_list_module_tasks"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("buildTools 输出的所有参数与返回 Schema 均符合 DSH JSON Schema 子集约束", () => {
	const { root, dshHome, resolved } = makeTempFixture();
	const ALLOWED_KEYS = new Set(["type", "oneOf", "properties", "required", "additionalProperties", "items", "enum", "const", "description", "title", "default"]);
	function checkNode(node, pathLabel) {
		assert.equal(typeof node, "object", `${pathLabel} must be object`);
		for (const key of Object.keys(node)) {
			assert.ok(ALLOWED_KEYS.has(key), `${pathLabel}.${key} is not in DSH supported JSON Schema subset`);
		}
		if ("type" in node) {
			assert.equal(typeof node.type, "string", `${pathLabel}.type must be a single string, not array`);
		}
		if (Array.isArray(node.oneOf)) {
			node.oneOf.forEach((branch, idx) => checkNode(branch, `${pathLabel}.oneOf[${idx}]`));
		}
		if (node.properties && typeof node.properties === "object") {
			for (const [k, v] of Object.entries(node.properties)) checkNode(v, `${pathLabel}.properties.${k}`);
		}
		if (node.items && typeof node.items === "object") {
			checkNode(node.items, `${pathLabel}.items`);
		}
	}
	try {
		const bus = createModuleBus({ resolved, dshHome, sessionController: makeFakeHost().sessionController });
		for (const tool of bus.buildTools()) {
			checkNode(tool.parameters, `${tool.name}.parameters`);
			checkNode(tool.output.schema, `${tool.name}.output.schema`);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("当宿主提供 resolveAgent 时，派单与回执优先通过 agent.followup 投递原生 turn-trigger 消息（避免生成用户大气泡）", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const host = makeFakeHost({
		items: [
			{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100 },
			{ sessionId: "ops-1", cwd: opsMod.dir, origin: "user", updatedAt: 90 }
		],
		pinnedIds: ["main-1", "ops-1"]
	});
	const followups = [];
	host.sessionController.resolveAgent = async (sessionId) => ({
		agent: {
			followup(msg) {
				followups.push({ sessionId, msg });
			}
		}
	});

	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	const dispatched = await bus.dispatchModule({
		module: "Ops",
		title: "体检磁盘",
		task: "查磁盘与服务"
	}, makeExec({ id: "main-1", cwd: resolved.workDir }));

	await bus.reportMain({
		taskId: dispatched.taskId,
		status: "completed",
		summary: "磁盘正常"
	}, makeExec({ id: "ops-1", cwd: opsMod.dir }));

	// 全程走 agent.followup，不走会产生用户气泡的 sessionController.prompt
	assert.equal(host.prompts.length, 0);
	assert.equal(followups.length, 2);
	assert.equal(followups[0].sessionId, "ops-1");
	assert.equal(followups[0].msg.source.kind, "pod-module-bus");
	assert.equal(followups[0].msg.source.form, "notice");
	assert.match(followups[0].msg.source.summary, /Ops/);
	assert.equal(followups[1].sessionId, "main-1");
	assert.equal(followups[1].msg.source.kind, "pod-module-bus");
	assert.equal(followups[1].msg.source.form, "notice");
	assert.match(followups[1].msg.source.summary, /Ops 回报/);
});

test("requestMain 允许子模块主动提交提权申请并唤醒主会话，同时拒绝主会话/子智能体及暂停模块调用", async (t) => {
	const { root, dshHome, resolved } = makeTempFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const surfMod = resolved.modules.find((m) => m.name === "Surf");
	const host = makeFakeHost({
		items: [
			{ sessionId: "main-1", cwd: resolved.workDir, origin: "user", updatedAt: 100, projections: { values: { title: "Pod" } } },
			{ sessionId: "surf-1", cwd: surfMod.dir, origin: "user", updatedAt: 90, projections: { values: { title: "Surf" } } }
		],
		pinnedIds: ["main-1", "surf-1"]
	});
	const followups = [];
	host.sessionController.resolveAgent = async (sessionId) => ({
		agent: {
			followup(msg) {
				followups.push({ sessionId, msg });
			}
		}
	});

	const bus = createModuleBus({
		resolved,
		dshHome,
		sessionController: host.sessionController,
		workspaceController: host.workspaceController,
		workspaceRegistry: host.workspaceRegistry
	});

	// 主会话与子智能体不可调用 requestMain
	await assert.rejects(
		() => bus.requestMain({ title: "自申", reason: "测试" }, makeExec({ id: "main-1", cwd: resolved.workDir })),
		/仅限常驻子模块调用/
	);
	await assert.rejects(
		() => bus.requestMain({ title: "子代理申", reason: "测试" }, makeExec({ id: "sub-1", cwd: surfMod.dir, origin: "subagent" })),
		/子智能体不能直接/
	);

	// Surf 正常提交提权安装申请
	const reqRes = await bus.requestMain({
		title: "安装 Docker 与 Pod 浏览器",
		reason: "当前机器未安装 Docker 与 Playwright MCP，需要 root 权限完成安装",
		commands: "sudo apt-get update && sudo apt-get install -y docker.io",
		expectedResult: "安装完成后派 Surf 打开 https://example.com 验证"
	}, makeExec({ id: "surf-1", cwd: surfMod.dir }));

	assert.equal(reqRes.ok, true);
	assert.equal(reqRes.module, "Surf");
	assert.equal(reqRes.deliveredToMain, true);
	assert.equal(reqRes.mainSessionId, "main-1");
	assert.equal(followups.length, 1);
	assert.equal(followups[0].sessionId, "main-1");
	assert.equal(followups[0].msg.source.kind, "pod-module-bus");
	assert.match(followups[0].msg.content[0].text, /\[模块提权\/协助申请/);
	assert.match(followups[0].msg.content[0].text, /docker\.io/);

	// 暂停 Surf 后拒绝申请
	await setPauseState(dshHome, resolved.workDir, { scope: "module", module: "surf", paused: true });
	await assert.rejects(
		() => bus.requestMain({ title: "再次申请", reason: "测试暂停" }, makeExec({ id: "surf-1", cwd: surfMod.dir })),
		/处于暂停状态/
	);
});
