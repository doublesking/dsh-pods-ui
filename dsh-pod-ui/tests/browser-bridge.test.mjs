import test from "node:test";
import assert from "node:assert/strict";

import { execBrowserAction, getBrowserStatus } from "../lib/browser-bridge.js";

test("getBrowserStatus: queries 127.0.0.1 dashboard with matching Origin and enriches active tab", async () => {
	const seen = [];
	const mockFetch = async (url, init = {}) => {
		seen.push({ url, headers: init.headers });
		if (url === "http://127.0.0.1:4848/api/sessions") {
			return new Response(JSON.stringify({
				sessions: [
					{ session: "default", port: 41301, engine: "chrome" },
					{ session: "fast", port: 41302, engine: "lightpanda" }
				]
			}), { status: 200, headers: { "content-type": "application/json" } });
		}
		if (url === "http://127.0.0.1:4848/api/session/41301/tabs") {
			return new Response(JSON.stringify({
				tabs: [
					{ url: "https://example.org", title: "Example", active: false },
					{ url: "https://github.com", title: "GitHub", active: true }
				]
			}), { status: 200, headers: { "content-type": "application/json" } });
		}
		if (url === "http://127.0.0.1:4848/api/session/41302/tabs") {
			return new Response("err", { status: 500 });
		}
		throw new Error(`unexpected url: ${url}`);
	};

	const result = await getBrowserStatus({ browserUrl: "https://surf.example.com", browserDashboardPort: 4848 }, { fetchImpl: mockFetch });
	assert.equal(result.ok, true);
	assert.equal(result.available, true);
	assert.equal(result.browserUrl, "https://surf.example.com");
	assert.deepEqual(result.sessions, [
		{ session: "default", engine: "chrome", port: 41301, url: "https://github.com", title: "GitHub", tabCount: 2 },
		{ session: "fast", engine: "lightpanda", port: 41302, url: "", title: "", tabCount: 0 }
	]);
	assert.ok(seen.every((s) => s.headers?.Origin === "http://127.0.0.1:4848"));
});

test("getBrowserStatus: degrades cleanly when dashboard is unreachable or returns non-200", async () => {
	const down = await getBrowserStatus({ browserUrl: "https://surf.example.com" }, {
		fetchImpl: async () => { throw new Error("ECONNREFUSED"); }
	});
	assert.deepEqual(down, { ok: true, available: false, browserUrl: "https://surf.example.com", sessions: [] });

	const forbidden = await getBrowserStatus({ browserUrl: "" }, {
		fetchImpl: async () => new Response("forbidden", { status: 403 })
	});
	assert.deepEqual(forbidden, { ok: true, available: false, browserUrl: "", sessions: [] });
});

test("execBrowserAction: allows whitelisted actions, normalizes public URLs, and sends Origin header", async () => {
	const calls = [];
	const mockFetch = async (url, init = {}) => {
		calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
		return new Response(JSON.stringify({ success: true, stdout: "ok" }), { status: 200 });
	};

	const opened = await execBrowserAction(
		{ browserDashboardPort: 4999 },
		{ action: "open", session: "surf-1", url: "example.com/docs" },
		{ fetchImpl: mockFetch }
	);
	assert.equal(opened.ok, true);
	assert.equal(opened.status, 200);
	assert.deepEqual(calls[0], {
		url: "http://127.0.0.1:4999/api/exec",
		method: "POST",
		headers: {
			Origin: "http://127.0.0.1:4999",
			"Content-Type": "application/json",
			Accept: "application/json"
		},
		body: { args: ["--session", "surf-1", "open", "https://example.com/docs"] }
	});

	for (const act of ["back", "forward", "reload", "close"]) {
		const res = await execBrowserAction({}, { action: act }, { fetchImpl: mockFetch });
		assert.equal(res.ok, true, `${act} should succeed`);
	}
	assert.deepEqual(calls[calls.length - 1].body, { args: ["close"] });
});

test("execBrowserAction: blocks disallowed actions, bad session names, and private/local SSRF targets", async () => {
	const neverFetch = async () => {
		assert.fail("must not call dashboard for rejected requests");
	};

	const badAction = await execBrowserAction({}, { action: "eval" }, { fetchImpl: neverFetch });
	assert.equal(badAction.ok, false);
	assert.equal(badAction.status, 400);

	const badSession = await execBrowserAction({}, { action: "reload", session: "../evil;rm" }, { fetchImpl: neverFetch });
	assert.equal(badSession.ok, false);
	assert.equal(badSession.status, 400);

	for (const badUrl of [
		"",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"http://localhost:3083",
		"http://127.0.0.1:4848/api/sessions",
		"http://100.64.0.1:4848",
		"http://192.168.1.1/",
		"http://10.0.0.1/",
		"http://172.16.0.5/",
		"http://169.254.169.254/latest/meta-data"
	]) {
		const res = await execBrowserAction({}, { action: "open", url: badUrl }, { fetchImpl: neverFetch });
		assert.equal(res.ok, false, `must reject ${badUrl}`);
		assert.equal(res.status, 400);
	}

	for (const badVp of [
		{ width: 100, height: 800 },
		{ width: 800, height: 100 },
		{ width: 5000, height: 800 },
		{ width: "abc", height: 800 }
	]) {
		const res = await execBrowserAction({}, { action: "viewport", ...badVp }, { fetchImpl: neverFetch });
		assert.equal(res.ok, false);
		assert.equal(res.status, 400);
	}
});

test("execBrowserAction: viewport forwards set viewport <w> <h>", async () => {
	let sent = null;
	const res = await execBrowserAction({}, { action: "viewport", session: "default", width: 724.6, height: 880.2 }, {
		fetchImpl: async (_url, init) => {
			sent = JSON.parse(init.body);
			return new Response(JSON.stringify({ success: true, stdout: "ok" }), { status: 200 });
		}
	});
	assert.equal(res.ok, true);
	assert.deepEqual(sent, { args: ["--session", "default", "set", "viewport", "725", "880"] });
});

test("execBrowserAction: inserttext and press support Chinese text input and optional Enter submit", async () => {
	const sent = [];
	const mockFetch = async (_url, init) => {
		sent.push(JSON.parse(init.body));
		return new Response(JSON.stringify({ success: true, stdout: "ok" }), { status: 200 });
	};

	const r1 = await execBrowserAction({}, { action: "inserttext", session: "s1", text: "你好世界", submit: true }, { fetchImpl: mockFetch });
	assert.equal(r1.ok, true);
	assert.deepEqual(sent, [
		{ args: ["--session", "s1", "keyboard", "inserttext", "你好世界"] },
		{ args: ["--session", "s1", "press", "Enter"] }
	]);

	const r2 = await execBrowserAction({}, { action: "press", session: "s1", key: "Backspace" }, { fetchImpl: mockFetch });
	assert.equal(r2.ok, true);
	assert.deepEqual(sent[2], { args: ["--session", "s1", "press", "Backspace"] });

	const badText = await execBrowserAction({}, { action: "inserttext", text: "" }, { fetchImpl: mockFetch });
	assert.equal(badText.ok, false);
	assert.equal(badText.status, 400);

	const badKey = await execBrowserAction({}, { action: "press", key: "Control+Alt+Delete" }, { fetchImpl: mockFetch });
	assert.equal(badKey.ok, false);
	assert.equal(badKey.status, 400);
});
