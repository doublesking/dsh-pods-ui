/**
 * 记忆与外发消息写前密钥脱敏（纯函数，无外部依赖）。
 * 规则参考 OpenMausBot memory redaction：把疑似 API Key / Token / 私钥 / 密码替换为 «redacted N chars»，
 * 同时提供只读 scanSecrets() 供 Sentinel 健康巡检使用（绝不回显原始密钥明文）。
 */

const PLACEHOLDER_RE = /^(?:<[^>]*>|\$\{[^}]*\}|\$[A-Z0-9_]+|\{\{[^}]*\}\}|«redacted\b|\*+|x{4,}|your[_-]|example|changeme|placeholder|redacted|none|null|true|false|empty|unset|todo|tbd)/i;

const STANDALONE_RULES = [
	{
		kind: "private_key",
		re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
	},
	{
		kind: "api_key",
		re: /\bsk-(?:proj-|ant-[A-Za-z0-9-]+-)?[A-Za-z0-9_-]{20,}\b/g
	},
	{
		kind: "github_token",
		re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g
	},
	{
		kind: "aws_access_key",
		re: /\bAKIA[0-9A-Z]{16}\b/g
	},
	{
		kind: "google_api_key",
		re: /\bAIza[0-9A-Za-z_-]{35}\b/g
	},
	{
		kind: "slack_token",
		re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g
	},
	{
		kind: "bearer_jwt",
		re: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
	},
	{
		kind: "webhook_url",
		re: /https:\/\/(?:open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/|qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=|oapi\.dingtalk\.com\/robot\/send\?access_token=|hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\/)[^\s"'`<>)]+/g
	}
];

const ASSIGNMENT_RE = /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|bot[_-]?token|app[_-]?secret|client[_-]?secret|webhook[_-]?secret|signing[_-]?secret|private[_-]?key|password|passwd|secret[_-]?key)\b\s*[:=]\s*["']?)([^\s"'`#;,]{8,})(["']?)/gi;

function marker(length) {
	return `«redacted ${length} chars»`;
}

function lineNumberAt(text, index) {
	let line = 1;
	for (let i = 0; i < index; i++) {
		if (text.charCodeAt(i) === 10) line += 1;
	}
	return line;
}

/**
 * 脱敏文本中的疑似密钥。
 * 返回 { text, redactedCount, findings: [{ line, kind, length }] }（不含任何明文值）。
 */
export function redactSecrets(input) {
	if (typeof input !== "string" || input.length === 0) {
		return { text: typeof input === "string" ? input : "", redactedCount: 0, findings: [] };
	}
	let out = input;
	const findings = [];

	for (const { kind, re } of STANDALONE_RULES) {
		re.lastIndex = 0;
		out = out.replace(re, (match, offset) => {
			if (match.includes("«redacted ")) return match;
			findings.push({ line: lineNumberAt(out, offset), kind, length: match.length });
			if (kind === "bearer_jwt") {
				const tokenLen = match.replace(/^Bearer\s+/i, "").length;
				return `Bearer ${marker(tokenLen)}`;
			}
			return marker(match.length);
		});
	}

	ASSIGNMENT_RE.lastIndex = 0;
	out = out.replace(ASSIGNMENT_RE, (full, prefix, value, suffix, offset) => {
		if (PLACEHOLDER_RE.test(value)) return full;
		if (/^https?:\/\//i.test(value)) return full;
		findings.push({ line: lineNumberAt(out, offset), kind: "credential_assignment", length: value.length });
		return `${prefix}${marker(value.length)}${suffix}`;
	});

	findings.sort((a, b) => a.line - b.line);
	return { text: out, redactedCount: findings.length, findings };
}

/** 只读扫描疑似密钥位置与类型（绝不返回密钥原文）。 */
export function scanSecrets(input) {
	return redactSecrets(input).findings;
}

/** 对 URL / Token 做前端安全掩码（仅留前段主机与末尾 4 位）。 */
export function maskWebhookUrl(url) {
	if (typeof url !== "string" || url.trim() === "") return "";
	try {
		const parsed = new URL(url);
		const tail = url.length > 8 ? url.slice(-4) : "••••";
		return `${parsed.origin}${parsed.pathname.slice(0, 18)}••••${tail}`;
	} catch {
		return "••••";
	}
}
