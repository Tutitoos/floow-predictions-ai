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
	if (seen < opts.contextTurns) start = 0

	const cap = Math.max(
		1,
		Math.floor(opts.maxContextChars / (opts.contextTurns * 2)),
	)
	const lines: string[] = []
	for (const t of turns.slice(start)) {
		let s = redactSecrets(t.text).replace(/\s+/g, " ").trim()
		if (s.length > cap) {
			s =
				t.role === "user"
					? `${s.slice(0, cap - 1)}…`
					: `…${s.slice(s.length - (cap - 1))}`
		}
		lines.push(`${t.role === "user" ? "User" : "Assistant"}: ${s}`)
	}
	return lines.join("\n")
}
