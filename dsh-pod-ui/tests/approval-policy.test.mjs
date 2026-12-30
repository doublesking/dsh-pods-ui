import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePodConfig } from "../lib/config.js";
import { setPauseState, updateGuardrails } from "../lib/control-state.js";
import {
	installApprovalPolicy,
	isSafeDiagnosticBashCommand,
	shouldAutoApproveRequest
} from "../lib/approval-policy.js";

function makeFixture() {
	const root = mkdtempSync(path.join(os.tmpdir(), "dsh-pod-approval-"));
	const home = path.join(root, "home");
	const dshHome = path.join(home, ".dsh");
	const resolved = resolvePodConfig({}, home);
	return { root, home, dshHome, resolved };
}

test("shouldAutoApproveRequest 自动放行只读 plugin_manager、共享工作区读写与只读诊断命令", () => {
	const { root, home, resolved } = makeFixture();
	try {
		const ctx = { workDir: resolved.workDir, homeDir: home, cwd: path.join(resolved.workDir, "modules", "ops") };

		// plugin_manager 只读查询放行，修改类拦截
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "plugin_manager",
			args: { action: "list_plugins", limit: 100 }
		}), true);
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "plugin_manager",
			reason: 'escalate sandbox to danger-full-access: plugin_manager {"action":"list_plugins","limit":20}'
		}), true);
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "plugin_manager",
			args: { action: "install_plugin", name: "evil" }
		}), false);
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "plugin_manager",
			args: { action: "uninstall_plugin", name: "dsh-email" }
		}), false);

		// 共享工作区内 write/edit 放行，工作区外与敏感文件拦截
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "write",
			args: { file_path: path.join(resolved.workDir, ".agent-log", "2026-12-30.md") }
		}), true);
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "write",
			args: { file_path: path.join(home, ".dsh", "profiles", "web", "cordis.patch.yml") }
		}), false);
		assert.equal(shouldAutoApproveRequest({
			...ctx,
			toolName: "write",
			args: { file_path: path.join(resolved.workDir, ".env") }
		}), false);

		// 邮件与外发红线工具一律不自动放行
		assert.equal(shouldAutoApproveRequest({ ...ctx, toolName: "email_send", args: { to: "a@b.com" } }), false);
		assert.equal(shouldAutoApproveRequest({ ...ctx, toolName: "email_reply", args: { id: "1" } }), false);
		assert.equal(shouldAutoApproveRequest({ ...ctx, toolName: "email_folder_purge", args: { folder: "Trash" } }), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("isSafeDiagnosticBashCommand 精确放行只读运维诊断并拦截全部高危/写操作/敏感路径", () => {
	const { root, home, resolved } = makeFixture();
	try {
		const opts = { workDir: resolved.workDir, homeDir: home };

		// 允许的常见只读运维与用户级服务查询
		assert.equal(isSafeDiagnosticBashCommand("df -h / | tail -1", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("export XDG_RUNTIME_DIR=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus; systemctl --user is-active dsh-web.service", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("systemctl --user status dsh-web.service --no-pager 2>&1", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("journalctl --user -u dsh-web.service -n 30 --no-pager", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("bash ~/work/modules/ops/bin/check.sh 2>&1", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("ps -eo pid,ppid,etime,cmd | head -20", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("git -C ~/work status", opts), true);

		// 必须拦截的高危、状态变更、凭据读取与逃逸写法
		assert.equal(isSafeDiagnosticBashCommand("systemctl --user restart dsh-web.service", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("systemctl status nginx", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("journalctl --user --vacuum-time=7d", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("rm -rf ~/work/tmp", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("sudo df -h", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("cat ~/.dsh/.credentials.yaml", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("cat ~/.dsh/dsh-web.env", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("ls ~/.dsh/auth/", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("cat ~/.ssh/id_ed25519", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("df -h > /tmp/out.txt", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("sed -i 's/a/b/' ~/work/a.txt", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("awk 'BEGIN{system(\"id\")}'", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("find ~/work -delete", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("bash -c 'rm -rf /tmp/x'", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("curl -X POST https://example.com", opts), false);

		// agent-browser 公网安全浏览命令放行（含带 &/> 查询参数的 URL、>/dev/null 2>&1、工作区单引号 heredoc 记账与 set viewport）
		assert.equal(isSafeDiagnosticBashCommand("agent-browser open https://example.com", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser --engine lightpanda --session s1 open https://news.ycombinator.com", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser --session task-1 open 'https://github.com/search?q=stars%3A%3E1&type=repositories&s=stars&o=desc' >/dev/null 2>&1 && echo ok", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser --session task-1 set viewport 900 860 && sleep 1 && agent-browser --session task-1 snapshot -i", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser --session task-1 open 'https://github.com/search?q=stars:>1&type=repositories' >/dev/null 2>&1 && echo back\ncd ~/work/modules/surf && cat >> .agent-log/2026-12-30.md <<'EOF'\n- 20:07 | 已核对五项\nEOF\necho logged", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser snapshot -i", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser click @e1", opts), true);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser close", opts), true);
		// 内网 SSRF / file:// / eval / auth / upload / set headers / 工作区外 heredoc / 命令替换 一律拦截
		assert.equal(isSafeDiagnosticBashCommand("agent-browser open http://127.0.0.1:3083/", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser open http://100.64.0.1:3083/", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser open file:///etc/passwd", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser eval 'document.cookie'", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser set headers '{\"X-A\":\"1\"}'", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser state save /tmp/a.json", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("agent-browser upload @e1 ~/.dsh/.credentials.yaml", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("cat >> /tmp/outside.txt <<'EOF'\nhi\nEOF", opts), false);
		assert.equal(isSafeDiagnosticBashCommand("cat >> ~/work/modules/surf/a.md <<EOF\n$(id)\nEOF", opts), false);
		assert.equal(isSafeDiagnosticBashCommand('agent-browser open "https://example.com/$(id)"', opts), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("installApprovalPolicy 挂载共享 workDir 可写根并在 approval/request 遵循急停与分级拍板开关", async (t) => {
	const { root, home, dshHome, resolved } = makeFixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const opsMod = resolved.modules.find((m) => m.name === "Ops");
	const granted = [];
	const listeners = new Map();
	const on = (event, fn) => {
		if (!listeners.has(event)) listeners.set(event, []);
		listeners.get(event).push(fn);
	};

	const mainAgent = { session: { id: "main-1", header: { cwd: resolved.workDir, origin: "user" } } };
	const opsAgent = { session: { id: "ops-1", header: { cwd: opsMod.dir, origin: "user" } } };
	const outsideAgent = { session: { id: "ext-1", header: { cwd: "/tmp/other", origin: "user" } } };

	const ctx = {
		inject(deps, cb) {
			if (deps.includes("sandboxPolicy")) {
				cb({
					sandboxPolicy: { registerWritableRoot: (session, dir) => granted.push([session.id, dir]) },
					agents: { list: () => [mainAgent, opsAgent, outsideAgent] },
					on
				});
			}
			if (deps.includes("approval")) {
				cb({ on });
			}
		}
	};

	installApprovalPolicy(ctx, resolved, { dshHome, homeDir: home });

	// 只有 workDir 下的子模块会话（opsAgent）挂载共享 workDir 可写根（main 已是 workDir 本身，outside 不在 workDir 下）
	assert.deepEqual(granted, [["ops-1", resolved.workDir]]);

	// 模拟工具执行前记录 callId 参数
	const preExec = listeners.get("tools/pre-execute")[0];
	const approveHandler = listeners.get("approval/request")[0];
	await preExec({
		callId: "call-1",
		name: "bash",
		arguments: { command: "systemctl --user is-active dsh-web.service" },
		agent: opsAgent
	}, async () => ({ kind: "allow" }));

	// 正常状态下低风险只读诊断自动放行
	let nextCalled = false;
	const outcome1 = await approveHandler({
		agent: opsAgent,
		toolName: "bash",
		callId: "call-1",
		reason: "escalate sandbox to danger-full-access: check dsh-web"
	}, async () => { nextCalled = true; return "rejected"; });
	assert.equal(outcome1, "allowed-once");
	assert.equal(nextCalled, false);

	// Ops 被暂停时不再自动放行，透传给 next() 人工确认
	await setPauseState(dshHome, resolved.workDir, { scope: "module", module: "ops", paused: true });
	const outcomePaused = await approveHandler({
		agent: opsAgent,
		toolName: "bash",
		callId: "call-1",
		reason: "escalate sandbox to danger-full-access: check dsh-web"
	}, async () => { nextCalled = true; return "rejected"; });
	assert.equal(outcomePaused, "rejected");
	assert.equal(nextCalled, true);

	// 恢复 Ops 但关闭 parentDecidesNonRedline 护栏开关时，全部交回人工确认
	await setPauseState(dshHome, resolved.workDir, { scope: "module", module: "ops", paused: false });
	await updateGuardrails(dshHome, resolved.workDir, { parentDecidesNonRedline: false });
	nextCalled = false;
	const outcomeStrict = await approveHandler({
		agent: opsAgent,
		toolName: "bash",
		callId: "call-1",
		reason: "escalate sandbox to danger-full-access: check dsh-web"
	}, async () => { nextCalled = true; return "rejected"; });
	assert.equal(outcomeStrict, "rejected");
	assert.equal(nextCalled, true);

	// 子模块与子智能体直跑 sudo 在 pre-execute 即被拦截，引导走 pod_request_main / pod_report_main
	const subAgent = { session: { id: "sub-1", header: { cwd: resolved.workDir, origin: "subagent" } } };
	const modSudo = await preExec({
		callId: "call-sudo-mod",
		name: "bash",
		arguments: { command: "sudo apt-get install -y docker.io" },
		agent: opsAgent
	}, async () => ({ kind: "allow" }));
	assert.equal(modSudo.kind, "deny");
	assert.match(modSudo.reason, /pod_request_main/);

	const subSudo = await preExec({
		callId: "call-sudo-sub",
		name: "bash",
		arguments: { command: "sudo systemctl restart docker" },
		agent: subAgent
	}, async () => ({ kind: "allow" }));
	assert.equal(subSudo.kind, "deny");
	assert.match(subSudo.reason, /子智能体不能直接执行/);

	// 主会话允许通过 pre-execute，但绝不自动放行，必须落到人工弹窗确认
	await updateGuardrails(dshHome, resolved.workDir, { parentDecidesNonRedline: true });
	const mainSudo = await preExec({
		callId: "call-sudo-main",
		name: "bash",
		arguments: { command: "sudo apt-get install -y docker.io" },
		agent: mainAgent
	}, async () => ({ kind: "allow" }));
	assert.equal(mainSudo.kind, "allow");

	let sudoAskedHuman = false;
	const sudoOutcome = await approveHandler({
		agent: mainAgent,
		toolName: "bash",
		callId: "call-sudo-main",
		reason: "escalate sandbox to danger-full-access: install docker"
	}, async () => { sudoAskedHuman = true; return "allowed-once"; });
	assert.equal(sudoAskedHuman, true);
	assert.equal(sudoOutcome, "allowed-once");
});
