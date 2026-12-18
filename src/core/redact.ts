const REDACTED = "[REDACTED]"

// Order matters. Linear: every match can only start at a run start (lookbehind) or a fixed literal,
// and an unterminated PEM block consumes to end of input, so no start is rescanned.
const PATTERNS: readonly (readonly [RegExp, string])[] = [
	[
		/-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g,
		REDACTED,
	],
	[
		/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
		REDACTED,
	],
	[/sk-[A-Za-z0-9_-]{16,}/g, REDACTED],
	[/gh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
	[/AKIA[0-9A-Z]{16}/g, REDACTED],
	[/xox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
	[/(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/g, `$1${REDACTED}`],
	[
		/(?<![\w-])([\w-]*(?:password|passwd|secret|token|api[_-]?key))["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
		`$1=${REDACTED}`,
	],
]

export function redactSecrets(text: string): string {
	let out = text
	for (const [re, to] of PATTERNS) out = out.replace(re, to)
	return out
}
