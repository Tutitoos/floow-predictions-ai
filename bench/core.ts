import { buildPrompt } from "../src/core/prompt"
import { parseSuggestion } from "../src/core/sanitize"
import { buildTranscript } from "../src/core/transcript"
import type { Turn } from "../src/core/types"

const WARMUP = 500
const RUNS = 5000
const LIMIT_US = 1000
const opts = { contextTurns: 3, maxContextChars: 4000, maxSuggestionChars: 200 }

const SECRETS = [
	"sk-abcdefghijklmnopqrstuvwxyz012345",
	"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r",
	"password=hunter2hunter2",
]
const FILLER =
	"Refactor the parser so tokens are streamed, keep the public API stable and update the tests accordingly. "

const turns: Turn[] = []
for (let i = 0; i < 200; i++) {
	let text = `${i}: ${FILLER.repeat(4)}`
	if (i % 3 === 0) text += ` ${SECRETS[(i / 3) % SECRETS.length]}`
	turns.push({
		role: i % 2 === 0 ? "user" : "assistant",
		text: text.slice(0, 400),
	})
}

const RAW = '  "Yes, go ahead and apply the change."\nextra line'

let sink = 0
const once = () => {
	const t = buildTranscript(turns, opts)
	const p = buildPrompt(t, opts.maxSuggestionChars)
	sink +=
		p.length + (parseSuggestion(RAW, opts.maxSuggestionChars)?.length ?? 0)
}

for (let i = 0; i < WARMUP; i++) once()
const us = new Float64Array(RUNS)
for (let i = 0; i < RUNS; i++) {
	const t0 = Bun.nanoseconds()
	once()
	us[i] = (Bun.nanoseconds() - t0) / 1000
}
us.sort()
const at = (q: number) => us[Math.min(RUNS - 1, Math.ceil(q * RUNS) - 1)] ?? 0
const p99 = at(0.99)
console.log(
	`p50=${at(0.5).toFixed(1)}us p95=${at(0.95).toFixed(1)}us p99=${p99.toFixed(1)}us (limit ${LIMIT_US}us, ${RUNS} runs, sink=${sink})`,
)
if (p99 >= LIMIT_US) process.exit(1)
