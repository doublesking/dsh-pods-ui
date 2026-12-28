/**
 * 调度急停（Pause Control）与子智能体运行时护栏（Subagent Guardrails）状态管理（3.3.0）：
 * - 急停状态独立存于 $DSH_HOME/pod-control.json（0600 原子写盘），同时同步只读策略镜像到 workDir/.pod-runtime-policy.json；
 * - 支持按模块暂停/恢复与全局一键急停，暂停后保留记忆与会话，恢复即续；
 * - 护栏策略覆盖：空转熔断阈值（连续无进展续跑 / 同一错误 3 次）、分级拍板（非红线由父会话代答）、外部不可信输入降权、合并收割唤醒。
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile0600 } from "./memory-store.js";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const DEFAULT_GUARDRAILS = Object.freeze({
	maxStallContinuations: 2,
	maxIdenticalErrors: 3,
	parentDecidesNonRedline: true,
	untrustedInputDemotion: true,
	coalesceWakes: true
});

export function controlStatePath(dshHome) {
	return path.join(dshHome, "pod-control.json");
}

export function runtimePolicyPath(workDir) {
	return path.join(workDir, ".pod-runtime-policy.json");
}

function normalizeGuardrails(raw) {
	const src = raw && typeof raw === "object" ? raw : {};
	const clamp = (v, min, max, fallback) => {
		const n = Number.parseInt(String(v), 10);
		return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
	};
	return {
		maxStallContinuations: clamp(src.maxStallContinuations, 1, 10, DEFAULT_GUARDRAILS.maxStallContinuations),
		maxIdenticalErrors: clamp(src.maxIdenticalErrors, 2, 10, DEFAULT_GUARDRAILS.maxIdenticalErrors),
		parentDecidesNonRedline: src.parentDecidesNonRedline !== false,
		untrustedInputDemotion: src.untrustedInputDemotion !== false,
		coalesceWakes: src.coalesceWakes !== false
	};
}

function normalizePausedModules(raw) {
	if (!raw || typeof raw !== "object") return {};
	const out = {};
	for (const [key, val] of Object.entries(raw)) {
		const slug = String(key).toLowerCase();
		if (!SLUG_RE.test(slug) || !val || typeof val !== "object") continue;
		out[slug] = {
			pausedAt: typeof val.pausedAt === "string" ? val.pausedAt : new Date().toISOString(),
			reason: typeof val.reason === "string" ? val.reason.trim().slice(0, 140) : ""
		};
	}
	return out;
}

export async function loadControlState(dshHome) {
	const fallback = {
		globalPaused: false,
		globalReason: "",
		globalPausedAt: null,
		pausedModules: {},
		guardrails: { ...DEFAULT_GUARDRAILS },
		updatedAt: null
	};
	const file = controlStatePath(dshHome);
	if (!existsSync(file)) return fallback;
	try {
		const raw = JSON.parse(await readFile(file, "utf8"));
		return {
			globalPaused: raw?.globalPaused === true,
			globalReason: typeof raw?.globalReason === "string" ? raw.globalReason.slice(0, 140) : "",
			globalPausedAt: typeof raw?.globalPausedAt === "string" ? raw.globalPausedAt : null,
			pausedModules: normalizePausedModules(raw?.pausedModules),
			guardrails: normalizeGuardrails(raw?.guardrails),
			updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : null
		};
	} catch {
		return fallback;
	}
}

async function persistControlState(dshHome, workDir, state) {
	const next = {
		...state,
		updatedAt: new Date().toISOString()
	};
	await atomicWriteFile0600(controlStatePath(dshHome), `${JSON.stringify(next, null, 2)}\n`);
	if (typeof workDir === "string" && path.isAbsolute(workDir)) {
		// 同步一份不含任何凭据的运行时策略快照到工作区，方便主会话/Worker 启动时读取
		const mirror = {
			schema: "dsh-pod-runtime-policy/v1",
			globalPaused: next.globalPaused,
			globalReason: next.globalReason,
			pausedModules: Object.keys(next.pausedModules).sort(),
			guardrails: next.guardrails,
			updatedAt: next.updatedAt
		};
		await atomicWriteFile0600(runtimePolicyPath(workDir), `${JSON.stringify(mirror, null, 2)}\n`).catch(() => {});
	}
	return next;
}

/** 暂停或恢复全局 / 指定模块。 */
export async function setPauseState(dshHome, workDir, { scope, module: mod, paused, reason = "" } = {}) {
	const current = await loadControlState(dshHome);
	const cleanReason = typeof reason === "string" ? reason.trim().slice(0, 140) : "";

	if (scope === "global") {
		const next = await persistControlState(dshHome, workDir, {
			...current,
			globalPaused: Boolean(paused),
			globalReason: paused ? cleanReason : "",
			globalPausedAt: paused ? new Date().toISOString() : null
		});
		return { ok: true, status: 200, state: next };
	}

	if (scope === "module") {
		const slug = typeof mod === "string" ? mod.trim().toLowerCase() : "";
		if (!SLUG_RE.test(slug)) {
			return { ok: false, status: 400, error: "无效的模块标识" };
		}
		const pausedModules = { ...current.pausedModules };
		if (paused) {
			pausedModules[slug] = { pausedAt: new Date().toISOString(), reason: cleanReason };
		} else {
			delete pausedModules[slug];
		}
		const next = await persistControlState(dshHome, workDir, { ...current, pausedModules });
		return { ok: true, status: 200, state: next };
	}

	return { ok: false, status: 400, error: "scope 必须是 global 或 module" };
}

/** 更新子智能体运行时护栏配置。 */
export async function updateGuardrails(dshHome, workDir, patch = {}) {
	const current = await loadControlState(dshHome);
	const merged = normalizeGuardrails({ ...current.guardrails, ...(patch && typeof patch === "object" ? patch : {}) });
	const next = await persistControlState(dshHome, workDir, { ...current, guardrails: merged });
	return { ok: true, status: 200, state: next };
}

/**
 * 确定性空转检测辅助（供运行时或单测判定是否触发 failed(stalled)）：
 * - 连续 >= maxStallContinuations 次无有效工具调用；或
 * - 同一归一化错误签名连续 >= maxIdenticalErrors 次。
 */
export function evaluateStallStatus(runs = [], guardrails = DEFAULT_GUARDRAILS) {
	const policy = normalizeGuardrails(guardrails);
	let noProgressStreak = 0;
	let lastErr = null;
	let sameErrStreak = 0;

	for (const run of runs) {
		if (!run || typeof run !== "object") continue;
		if (run.hadSuccessfulToolCall === true) {
			noProgressStreak = 0;
		} else if (run.hadSuccessfulToolCall === false) {
			noProgressStreak += 1;
		}
		const errSig = typeof run.errorSignature === "string" && run.errorSignature.trim() !== "" ? run.errorSignature.trim() : null;
		if (errSig) {
			if (errSig === lastErr) sameErrStreak += 1;
			else {
				lastErr = errSig;
				sameErrStreak = 1;
			}
		} else {
			lastErr = null;
			sameErrStreak = 0;
		}
		if (noProgressStreak >= policy.maxStallContinuations) {
			return { stalled: true, reason: `连续 ${noProgressStreak} 次续跑无有效工具进展`, code: "no_progress" };
		}
		if (sameErrStreak >= policy.maxIdenticalErrors) {
			return { stalled: true, reason: `同一错误连续出现 ${sameErrStreak} 次（${lastErr.slice(0, 80)}）`, code: "identical_error" };
		}
	}
	return { stalled: false, reason: "", code: null };
}
