import { redactSecrets } from "./redact"
import type { Turn } from "./types"

export function buildTranscript(
	turns: readonly Turn[],
	opts: { contextTurns: number; maxContextChars: number },
): string {
	// A turn starts at each user message; leading assistant messages form their own group.
	let start = turns.length
	let seen = 0
	while (start > 0 && seen < opts.contextTurns) {
		start--
		if (turns[start]?.role === "user") seen++
	}

	const cap = Math.max(
		1,
		Math.floor(opts.maxContextChars / (opts.contextTurns * 2)),
	)
	const lines: string[] = []
	for (const t of turns.slice(start)) {
		let s = redactSecrets(t.text).replace(/\s+/g, " ").trim()
		if (s === "") continue
		if (s.length > cap) {
			// Never cut inside a surrogate pair.
			const isLow = (i: number) => {
				const c = s.charCodeAt(i)
				return c >= 0xdc00 && c <= 0xdfff
			}
			if (t.role === "user") {
				let end = cap - 1
				if (isLow(end)) end--
				s = `${s.slice(0, end)}…`
			} else {
				let from = s.length - (cap - 1)
				if (isLow(from)) from++
				s = `…${s.slice(from)}`
			}
		}
		lines.push(`${t.role === "user" ? "User" : "Assistant"}: ${s}`)
	}
	return lines.join("\n")
}
