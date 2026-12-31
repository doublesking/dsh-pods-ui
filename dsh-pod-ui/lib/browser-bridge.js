/**
 * agent-browser 本机面板桥接（3.3.0）：
 * - 只读查询本机 127.0.0.1:<port> 上的活跃浏览器会话与当前标签页信息（避免前端跨域与未鉴权暴露）；
 * - 转发严格白名单化的安全浏览器导航动作（back / forward / reload / open / close），禁止内网/本地 SSRF。
 */
const ALLOWED_ACTIONS = new Set(["back", "forward", "reload", "open", "close", "viewport", "inserttext", "press"]);
const ALLOWED_PRESS_KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const SESSION_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const PRIVATE_OR_LOCAL_HOST_RE = /^(?:localhost|127\.|0\.0\.0\.0|\[::1\]|::1|169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i;

function baseOrigin(resolved) {
	const port = Number.isInteger(resolved?.browserDashboardPort) ? resolved.browserDashboardPort : 4848;
	return `http://127.0.0.1:${port}`;
}

function normalizeNavigateUrl(raw) {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed === "" || trimmed.length > 2048) return null;
	const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? `https://${trimmed}` : null);
	if (!withProto) return null;
	try {
		const parsed = new URL(withProto);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		if (PRIVATE_OR_LOCAL_HOST_RE.test(parsed.hostname)) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

function extractActiveTab(rawTabs) {
	const list = Array.isArray(rawTabs)
		? rawTabs
		: Array.isArray(rawTabs?.tabs)
			? rawTabs.tabs
			: Array.isArray(rawTabs?.data?.tabs)
				? rawTabs.data.tabs
				: [];
	const active = list.find((t) => t?.active) ?? list[0] ?? null;
	return {
		url: typeof active?.url === "string" ? active.url : "",
		title: typeof active?.title === "string" ? active.title : "",
		tabCount: list.length
	};
}

/** 读取本机 agent-browser 面板的在线状态与所有活跃会话。 */
export async function getBrowserStatus(resolved, { fetchImpl = fetch, timeoutMs = 1800 } = {}) {
	const origin = baseOrigin(resolved);
	const headers = { Origin: origin, Accept: "application/json" };
	const browserUrl = typeof resolved?.browserUrl === "string" ? resolved.browserUrl : "";
	try {
		const res = await fetchImpl(`${origin}/api/sessions`, {
			headers,
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!res.ok) {
			return { ok: true, available: false, browserUrl, sessions: [] };
		}
		const raw = await res.json();
		const list = Array.isArray(raw) ? raw : Array.isArray(raw?.sessions) ? raw.sessions : [];
		const sessions = await Promise.all(list.map(async (item) => {
			const port = Number(item?.port);
			const session = typeof item?.session === "string" ? item.session : "";
			const engine = typeof item?.engine === "string" ? item.engine : "chrome";
			let tabInfo = { url: "", title: "", tabCount: 0 };
			if (Number.isInteger(port) && port >= 1 && port <= 65535) {
				try {
					const tRes = await fetchImpl(`${origin}/api/session/${port}/tabs`, {
						headers,
						signal: AbortSignal.timeout(1200)
					});
					if (tRes.ok) tabInfo = extractActiveTab(await tRes.json());
				} catch { /* ignore individual tab read error */ }
			}
			return {
				session,
				engine,
				port: Number.isInteger(port) ? port : null,
				url: tabInfo.url,
				title: tabInfo.title,
				tabCount: tabInfo.tabCount
			};
		}));
		return { ok: true, available: true, browserUrl, sessions };
	} catch {
		return { ok: true, available: false, browserUrl, sessions: [] };
	}
}

async function postDashboardExec(origin, args, { fetchImpl, timeoutMs }) {
	const res = await fetchImpl(`${origin}/api/exec`, {
		method: "POST",
		headers: {
			Origin: origin,
			"Content-Type": "application/json",
			Accept: "application/json"
		},
		body: JSON.stringify({ args }),
		signal: AbortSignal.timeout(timeoutMs)
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok || data?.success === false) {
		return {
			ok: false,
			status: res.ok ? 400 : res.status,
			error: String(data?.stderr || data?.error || `HTTP ${res.status}`)
		};
	}
	return { ok: true, status: 200, stdout: typeof data?.stdout === "string" ? data.stdout : "" };
}

/** 通过本机 agent-browser 面板执行严格白名单化的安全导航、视口适配与中文文本输入操作。 */
export async function execBrowserAction(resolved, { action, session = "", url = "", width, height, text = "", key = "", submit = false } = {}, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
	const act = typeof action === "string" ? action.trim().toLowerCase() : "";
	if (!ALLOWED_ACTIONS.has(act)) {
		return { ok: false, status: 400, error: "不支持的浏览器操作" };
	}
	const cleanSession = typeof session === "string" ? session.trim() : "";
	if (cleanSession !== "" && !SESSION_NAME_RE.test(cleanSession)) {
		return { ok: false, status: 400, error: "无效的会话名" };
	}

	const prefix = cleanSession ? ["--session", cleanSession] : [];
	const args = [...prefix];
	if (act === "open") {
		const safeUrl = normalizeNavigateUrl(url);
		if (!safeUrl) return { ok: false, status: 400, error: "仅支持打开公网 http(s) 地址" };
		args.push("open", safeUrl);
	} else if (act === "viewport") {
		const w = Math.round(Number(width));
		const h = Math.round(Number(height));
		if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || w > 2560 || h < 200 || h > 2160) {
			return { ok: false, status: 400, error: "视口尺寸超出安全范围（宽 320–2560，高 200–2160）" };
		}
		args.push("set", "viewport", String(w), String(h));
	} else if (act === "inserttext") {
		if (typeof text !== "string" || text.length === 0 || text.length > 2000) {
			return { ok: false, status: 400, error: "输入文本须为 1–2000 字符" };
		}
		args.push("keyboard", "inserttext", text);
	} else if (act === "press") {
		const cleanKey = typeof key === "string" ? key.trim() : "";
		if (!ALLOWED_PRESS_KEYS.has(cleanKey)) {
			return { ok: false, status: 400, error: "不支持的快捷按键" };
		}
		args.push("press", cleanKey);
	} else {
		args.push(act);
	}

	const origin = baseOrigin(resolved);
	try {
		const first = await postDashboardExec(origin, args, { fetchImpl, timeoutMs });
		if (!first.ok) return first;
		if (act === "inserttext" && submit === true) {
			return await postDashboardExec(origin, [...prefix, "press", "Enter"], { fetchImpl, timeoutMs });
		}
		return first;
	} catch (error) {
		return { ok: false, status: 502, error: `本机浏览器面板不可达：${String(error?.message ?? error)}` };
	}
}
