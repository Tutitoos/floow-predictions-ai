const REDACTED = "[REDACTED]"

// Order matters. All quantifiers are bounded by disjoint delimiters, so matching is linear.
const PATTERNS: readonly (readonly [RegExp, string])[] = [
	[
		/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
		REDACTED,
	],
	[
		/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
		REDACTED,
	],
	[/sk-[A-Za-z0-9_-]{16,}/g, REDACTED],
	[/gh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
	[/AKIA[0-9A-Z]{16}/g, REDACTED],
	[/xox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
	[/(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/g, `$1${REDACTED}`],
	[
		/\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
		`$1=${REDACTED}`,
	],
]

export function redactSecrets(text: string): string {
	let out = text
	for (const [re, to] of PATTERNS) out = out.replace(re, to)
	return out
}
