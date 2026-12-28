#!/usr/bin/env node
/**
 * 宿主密文 CLI 代理消费者（secret_cli，借鉴 Tobs decisions/secrets.md）：
 * 从加密密文保险箱读取指定 ID，仅注入到子进程环境变量中，不通过命令行参数传递，
 * 并实时擦除子进程 stdout/stderr 中任何意外回显的密文原文。
 *
 * 用法：
 *   node lib/secret-exec.js --secret <id> [--env VAR_NAME] [--dsh-home ~/.dsh] -- <cmd> [args...]
 */
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { defaultDshHome } from "./bootstrap.js";
import { resolveSecretForHost, scrubSecretValue } from "./secret-vault.js";

function parseArgs(argv) {
	const sep = argv.indexOf("--");
	const own = sep >= 0 ? argv.slice(0, sep) : argv;
	const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
	const opts = { secretId: "", envOverride: "", dshHome: null, cmd };
	for (let i = 0; i < own.length; i++) {
		if (own[i] === "--secret" && own[i + 1]) opts.secretId = own[++i];
		else if (own[i] === "--env" && own[i + 1]) opts.envOverride = own[++i];
		else if (own[i] === "--dsh-home" && own[i + 1]) opts.dshHome = path.resolve(own[++i]);
	}
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.secretId || opts.cmd.length === 0) {
	process.stderr.write("Usage: node lib/secret-exec.js --secret <id> [--env VAR_NAME] [--dsh-home DIR] -- <command> [args...]\n");
	process.exit(2);
}

const dshHome = opts.dshHome ?? defaultDshHome(os.homedir());
let secret;
try {
	secret = await resolveSecretForHost(dshHome, opts.secretId);
} catch (error) {
	process.stderr.write(`secret-exec: ${String(error?.message ?? error)}\n`);
	process.exit(1);
}

const envVar = (opts.envOverride || secret.envVar || "").trim();
if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(envVar)) {
	process.stderr.write("secret-exec: target env var missing or invalid (pass --env VAR_NAME or set envVar in Vault)\n");
	process.exit(2);
}

const child = spawn(opts.cmd[0], opts.cmd.slice(1), {
	env: { ...process.env, [envVar]: secret.value },
	stdio: ["inherit", "pipe", "pipe"]
});

child.stdout.on("data", (chunk) => {
	process.stdout.write(scrubSecretValue(chunk.toString("utf8"), secret.value));
});
child.stderr.on("data", (chunk) => {
	process.stderr.write(scrubSecretValue(chunk.toString("utf8"), secret.value));
});
child.on("error", (err) => {
	process.stderr.write(`secret-exec: ${scrubSecretValue(String(err.message), secret.value)}\n`);
	process.exit(1);
});
child.on("close", (code) => {
	process.exit(code ?? 1);
});
