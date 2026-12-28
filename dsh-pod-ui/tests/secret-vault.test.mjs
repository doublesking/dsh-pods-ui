import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	createSecretRequest,
	dismissSecretRequest,
	listVaultStatus,
	resolveSecretForHost,
	revokeSecret,
	secretHttpFetch,
	setSecret,
	vaultFilePath,
	vaultKeyPath
} from "../lib/secret-vault.js";

const secretExecPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "secret-exec.js");

test("secret-vault: AES-256-GCM 0600 storage, request resolution, version rotation & immediate revocation", async () => {
	const dshHome = await mkdtemp(path.join(os.tmpdir(), "pod-vault-"));
	const plain = "super-secret-value-xyz-998877";

	// 1. 创建待填申请单
	const req = await createSecretRequest(dshHome, {
		id: "demo-api",
		label: "Demo API Key",
		reason: "调用外部查询接口",
		envVar: "DEMO_API_KEY",
		allowedHosts: ["api.example.com", "*.trusted.dev"],
		requestedBy: "Radar"
	});
	assert.equal(req.ok, true);
	let status = await listVaultStatus(dshHome);
	assert.equal(status.requests.length, 1);

	// 2. 用户加密入库，自动结清申请单；磁盘与列表接口绝不含明文
	const saved = await setSecret(dshHome, { id: "demo-api", value: plain });
	assert.equal(saved.ok, true);
	assert.equal(saved.secret.version, 1);
	assert.equal(saved.secret.envVar, "DEMO_API_KEY");
	assert.deepEqual(saved.secret.allowedHosts, ["api.example.com", "*.trusted.dev"]);

	const rawDisk = await readFile(vaultFilePath(dshHome), "utf8");
	assert.ok(!rawDisk.includes(plain), "ciphertext file on disk must never contain plaintext");
	assert.equal((await stat(vaultFilePath(dshHome))).mode & 0o777, 0o600);
	assert.equal((await stat(vaultKeyPath(dshHome))).mode & 0o777, 0o600);

	status = await listVaultStatus(dshHome);
	assert.equal(status.requests.length, 0);
	assert.equal(status.secrets.length, 1);
	assert.ok(!JSON.stringify(status).includes(plain), "listVaultStatus must never return plaintext");

	// 3. 版本轮换
	const rotated = await setSecret(dshHome, { id: "demo-api", value: "rotated-secret-223344" });
	assert.equal(rotated.secret.version, 2);
	await assert.rejects(() => resolveSecretForHost(dshHome, "demo-api", { expectedVersion: 1 }), /版本已轮换/);

	// 4. 立即撤销并擦除密文
	const revoked = await revokeSecret(dshHome, "demo-api");
	assert.equal(revoked.ok, true);
	assert.equal(revoked.secret.revoked, true);
	assert.equal(revoked.secret.version, 3);
	await assert.rejects(() => resolveSecretForHost(dshHome, "demo-api"), /已撤销/);

	// 5. 忽略申请单
	await createSecretRequest(dshHome, { id: "temp-req", label: "Temp" });
	const dismissed = await dismissSecretRequest(dshHome, "temp-req");
	assert.equal(dismissed.ok, true);
});

test("secretHttpFetch enforces allowedHosts + public HTTPS and scrubs echoed secrets", async () => {
	const dshHome = await mkdtemp(path.join(os.tmpdir(), "pod-vault-http-"));
	const secretVal = "top-secret-token-778899";
	await setSecret(dshHome, {
		id: "ext-svc",
		value: secretVal,
		allowedHosts: ["api.example.com", "*.sub.example.org"]
	});

	// 拒绝非白名单域名与内网地址
	const deniedHost = await secretHttpFetch(dshHome, { secretId: "ext-svc", url: "https://evil.attacker.com/steal" });
	assert.equal(deniedHost.ok, false);
	assert.equal(deniedHost.status, 403);

	const deniedLocal = await secretHttpFetch(dshHome, { secretId: "ext-svc", url: "https://127.0.0.1/admin" });
	assert.equal(deniedLocal.ok, false);
	assert.equal(deniedLocal.status, 400);

	// 命中通配域名白名单：注入请求头并擦除上游意外回显的密文
	let capturedAuth = "";
	const okRes = await secretHttpFetch(dshHome, {
		secretId: "ext-svc",
		url: "https://v1.sub.example.org/ping",
		fetchImpl: async (_url, init) => {
			capturedAuth = init.headers.Authorization;
			return new Response(`echo:${secretVal}`, { status: 200 });
		}
	});
	assert.equal(okRes.ok, true);
	assert.equal(capturedAuth, `Bearer ${secretVal}`);
	assert.ok(!okRes.bodyPreview.includes(secretVal), "echoed secret must be scrubbed from response");
	assert.match(okRes.bodyPreview, /«vault-redacted \d+ chars»/);
});

test("secret-exec.js injects secret into child env only and scrubs stdout echo", async () => {
	const dshHome = await mkdtemp(path.join(os.tmpdir(), "pod-vault-cli-"));
	const secretVal = "cli-injected-secret-556677";
	await setSecret(dshHome, { id: "cli-demo", value: secretVal, envVar: "MY_VAULT_TOKEN" });

	const out = execFileSync(
		process.execPath,
		[
			secretExecPath,
			"--secret", "cli-demo",
			"--dsh-home", dshHome,
			"--",
			process.execPath, "-e", 'process.stdout.write("len=" + process.env.MY_VAULT_TOKEN.length + ";val=" + process.env.MY_VAULT_TOKEN)'
		],
		{ encoding: "utf8" }
	);
	assert.match(out, /len=26/);
	assert.ok(!out.includes(secretVal), "secret-exec must scrub echoed secret from stdout");
	assert.match(out, /«vault-redacted 26 chars»/);
});
