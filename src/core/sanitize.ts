// All patterns are linear (no nested quantifiers).
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
const FORMAT = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2028\u2029\uFEFF]/g
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g
const PREFIX = /^(?:user:|usuario:|>)/i
const NONE = /^none\.?$/i
const WRAPPERS: Record<string, string> = {
	'"': '"',
	"'": "'",
	"`": "`",
	"«": "»",
}

export function parseSuggestion(
	raw: string,
	maxChars: number,
): string | undefined {
	const clean = raw.replace(ANSI, "").replace(FORMAT, "")
	let line = ""
	for (const l of clean.split(/\r?\n/)) {
		if (l.trim()) {
			line = l
			break
		}
	}
	let s = line.replace(CONTROL, "").trim().replace(PREFIX, "").trim()
	const close = WRAPPERS[s.charAt(0)]
	if (close) s = s.length >= 2 && s.endsWith(close) ? s.slice(1, -1).trim() : ""
	if (!s || NONE.test(s)) return undefined
	if (s.length > maxChars) {
		const cut = s.slice(0, maxChars)
		const sp = cut.lastIndexOf(" ")
		s = (sp > 0 ? cut.slice(0, sp) : cut).trimEnd()
		// A cut inside an emoji leaves a lone high surrogate; drop it.
		if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1)
	}
	return s
}
