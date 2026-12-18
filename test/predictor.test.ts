import { afterEach, beforeEach, expect, test } from "bun:test"
import { setTimeout as sleep } from "node:timers/promises"
import { DEFAULTS } from "../src/core/options"
import { buildPrompt } from "../src/core/prompt"
import { buildTranscript } from "../src/core/transcript"
import type { ModelRef, Options, Suggestion, Turn } from "../src/core/types"
import {
	type Host,
	type HostEvent,
	type Predictor,
	startPredictor,
} from "../src/server/predictor"

const TURNS: Turn[] = [
	{ role: "user", text: "should I use pytest or unittest" },
	{ role: "assistant", text: "pytest is simpler; which do you prefer?" },
]
const opts = (o: Partial<Options> = {}): Options => ({
	...DEFAULTS,
	models: [{ providerID: "p", id: "m" }],
	debug: true,
	...o,
})

type Emitted =
	| { name: "suggestion"; data: Suggestion }
	| { name: "cleared"; data: { sessionID: string } }

function fakeHost(
	cfg: {
		directory?: string
		turns?: Turn[]
		generate?: (
			prompt: string,
			model: ModelRef,
			signal: AbortSignal,
		) => Promise<string>
		context?: (sessionID: string, signal: AbortSignal) => Promise<Turn[]>
		sessionDirectory?: (id: string) => Promise<string | undefined>
		events?: (signal: AbortSignal) => AsyncIterable<HostEvent>
		emit?: (sessionID: string) => Promise<void>
	} = {},
) {
	const queue: HostEvent[] = []
	let wake: (() => void) | undefined
	const emitted: Emitted[] = []
	const prompts: string[] = []
	const signals: AbortSignal[] = []
	const logs: { level: string; msg: string; meta?: unknown }[] = []
	async function* events(signal: AbortSignal) {
		while (!signal.aborted) {
			const e = queue.shift()
			if (e) {
				yield e
				continue
			}
			const { promise, resolve } = Promise.withResolvers<void>()
			wake = resolve
			signal.addEventListener("abort", () => resolve(), { once: true })
			await promise
		}
	}
	function emit(name: "suggestion", data: Suggestion): Promise<void>
	function emit(name: "cleared", data: { sessionID: string }): Promise<void>
	async function emit(
		name: "suggestion" | "cleared",
		data: Suggestion | { sessionID: string },
	): Promise<void> {
		await cfg.emit?.(data.sessionID)
		if ("text" in data) emitted.push({ name: "suggestion", data })
		else emitted.push({ name: "cleared", data })
		void name
	}
	const host: Host = {
		directory: cfg.directory ?? "/a",
		events: cfg.events ?? events,
		sessionDirectory: async (id) => cfg.sessionDirectory?.(id) ?? "/a",
		context: async (id, s) => cfg.context?.(id, s) ?? cfg.turns ?? TURNS,
		generate: async (prompt, model, signal) => {
			prompts.push(prompt)
			signals.push(signal)
			return (await cfg.generate?.(prompt, model, signal)) ?? "pytest"
		},
		emit,
		log: (level, msg, meta) => logs.push({ level, msg, meta }),
	}
	return {
		host,
		emitted,
		prompts,
		signals,
		logs,
		push(e: HostEvent) {
			queue.push(e)
			wake?.()
		},
	}
}

const ok = (sessionID: string, directory?: string): HostEvent => ({
	type: "session.execution.succeeded",
	sessionID,
	...(directory ? { directory } : {}),
})

let running: Predictor[] = []
const start = (h: Host, o: Options = opts()) => {
	const p = startPredictor(h, o)
	running.push(p)
	return p
}
const unhandled: unknown[] = []
const onUnhandled = (e: unknown) => unhandled.push(e)
beforeEach(() => {
	running = []
	unhandled.length = 0
	process.on("unhandledRejection", onUnhandled)
})
afterEach(() => {
	for (const p of running) p.stop()
	process.off("unhandledRejection", onUnhandled)
})

test("succeeded turn generates with the built prompt, emits turn 1 and stores it", async () => {
	const f = fakeHost()
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await p.idle()
	const o = opts()
	expect(f.prompts).toEqual([
		buildPrompt(buildTranscript(TURNS, o), o.maxSuggestionChars),
	])
	expect(f.emitted).toEqual([
		{ name: "suggestion", data: { sessionID: "s1", turn: 1, text: "pytest" } },
	])
	expect(p.latest("s1")).toEqual({ sessionID: "s1", turn: 1, text: "pytest" })
})

test("directory resolved through the host when the event carries none", async () => {
	const f = fakeHost()
	const p = start(f.host)
	f.push(ok("s1"))
	await p.idle()
	expect(f.emitted).toHaveLength(1)
})

test("session in another directory does nothing", async () => {
	const f = fakeHost({ sessionDirectory: async () => "/b" })
	const p = start(f.host)
	f.push(ok("s1", "/b"))
	f.push(ok("s2"))
	await p.idle()
	expect(f.prompts).toEqual([])
	expect(f.emitted).toEqual([])
})

test("two hosts on different directories: only the owner generates", async () => {
	const a = fakeHost({ directory: "/a" })
	const b = fakeHost({ directory: "/b" })
	const pa = start(a.host)
	const pb = start(b.host)
	for (const f of [a, b]) f.push(ok("s1", "/a"))
	await Promise.all([pa.idle(), pb.idle()])
	expect(a.prompts).toHaveLength(1)
	expect(b.prompts).toHaveLength(0)
	expect(a.emitted).toHaveLength(1)
	expect(b.emitted).toHaveLength(0)
})

test("two hosts on the same directory: one generation via the global claim", async () => {
	const slow = async () => {
		await sleep(15)
		return "pytest"
	}
	const a = fakeHost({ generate: slow })
	const b = fakeHost({ generate: slow })
	const pa = start(a.host)
	const pb = start(b.host)
	for (const f of [a, b]) f.push(ok("s1", "/a"))
	await Promise.all([pa.idle(), pb.idle()])
	expect(a.prompts.length + b.prompts.length).toBe(1)
	expect(a.emitted.length + b.emitted.length).toBe(1)
})

test("started aborts the running generation, clears, and the next turn is 2", async () => {
	const f = fakeHost({
		generate: (_p, _m, signal) =>
			new Promise((_res, rej) =>
				signal.addEventListener("abort", () => rej(signal.reason), {
					once: true,
				}),
			),
	})
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await sleep(10)
	const first = f.signals[0]
	expect(first?.aborted).toBe(false)
	f.push({
		type: "session.execution.started",
		sessionID: "s1",
		directory: "/a",
	})
	await p.idle()
	expect(first?.aborted).toBe(true)
	expect(f.emitted).toEqual([{ name: "cleared", data: { sessionID: "s1" } }])
	f.push(ok("s1", "/a"))
	await sleep(10)
	expect(f.signals).toHaveLength(2)
	// second generation is hanging too; let it finish by replacing nothing: stop aborts it
	p.stop()
})

test("started then succeeded: turn 2 is produced even if the first run holds its claim a bit", async () => {
	let calls = 0
	const f = fakeHost({
		// First run ignores the abort signal in context(), holding its global claim for a few ms.
		context: async () => {
			if (++calls === 1) await sleep(25)
			return TURNS
		},
		generate: async () => "pytest",
	})
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await sleep(5)
	f.push({
		type: "session.execution.started",
		sessionID: "s1",
		directory: "/a",
	})
	f.push(ok("s1", "/a"))
	await p.idle()
	expect(f.emitted).toEqual([
		{ name: "cleared", data: { sessionID: "s1" } },
		{ name: "suggestion", data: { sessionID: "s1", turn: 2, text: "pytest" } },
	])
})

test.each([
	"session.deleted",
	"session.compaction.started",
	"session.revert.staged",
	"session.revert.committed",
])("%s clears the suggestion and the store entry", async (type) => {
	const f = fakeHost()
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await p.idle()
	expect(p.latest("s1")).toBeDefined()
	f.push({ type, sessionID: "s1", directory: "/a" })
	await p.idle()
	expect(p.latest("s1")).toBeUndefined()
	expect(f.emitted.at(-1)).toEqual({
		name: "cleared",
		data: { sessionID: "s1" },
	})
})

test("enabled: false does no work", async () => {
	const f = fakeHost()
	let subscribed = false
	const host: Host = {
		...f.host,
		events: (s) => {
			subscribed = true
			return f.host.events(s)
		},
	}
	const p = start(host, opts({ enabled: false }))
	f.push(ok("s1", "/a"))
	await p.idle()
	expect(subscribed).toBe(false)
	expect(f.prompts).toEqual([])
	expect(f.emitted).toEqual([])
	expect(p.latest("s1")).toBeUndefined()
})

test("generate failing on every model emits nothing, leaks no rejection, and the loop continues", async () => {
	let fail = true
	const f = fakeHost({
		generate: async () => {
			if (fail) throw new Error("boom")
			return "pytest"
		},
	})
	const p = start(
		f.host,
		opts({
			models: [
				{ providerID: "p", id: "m" },
				{ providerID: "p", id: "n" },
			],
		}),
	)
	f.push(ok("s1", "/a"))
	await p.idle()
	expect(f.emitted).toEqual([])
	fail = false
	f.push(ok("s1", "/a"))
	await p.idle()
	await sleep(5)
	expect(unhandled).toEqual([])
	expect(f.emitted).toEqual([
		{ name: "suggestion", data: { sessionID: "s1", turn: 2, text: "pytest" } },
	])
})

test("errors from context or emit are logged by class name only and the loop survives", async () => {
	let n = 0
	const f = fakeHost({
		context: async () => {
			if (++n === 1) throw new TypeError("secret transcript text")
			return TURNS
		},
		emit: async (id) => {
			if (id === "s2") throw new RangeError("secret suggestion text")
		},
	})
	const p = start(f.host)
	f.push(ok("s1", "/a")) // context throws
	f.push(ok("s2", "/a")) // emit throws
	f.push(ok("s3", "/a")) // fine
	await p.idle()
	const warns = f.logs.filter((l) => l.level === "warn")
	expect(warns.map((w) => w.meta)).toEqual([
		{ error: "TypeError" },
		{ error: "RangeError" },
	])
	expect(
		f.emitted.map((e) => e.name === "suggestion" && e.data.sessionID),
	).toContain("s3")
	expect(JSON.stringify(f.logs)).not.toContain("secret")
})

test("an event stream that throws is logged once and not retried", async () => {
	let subscriptions = 0
	const f = fakeHost({
		events: () => {
			subscriptions++
			return {
				[Symbol.asyncIterator]: () => ({
					next: () => Promise.reject(new SyntaxError("x")),
				}),
			}
		},
	})
	const p = start(f.host)
	await p.idle()
	await sleep(10)
	expect(subscriptions).toBe(1)
	expect(f.logs.filter((l) => l.level === "warn")).toHaveLength(1)
	expect(unhandled).toEqual([])
})

test("an event stream that ends is logged once", async () => {
	const f = fakeHost({
		events: async function* () {},
	})
	const p = start(f.host)
	await p.idle()
	await sleep(10)
	expect(f.logs.filter((l) => l.level === "warn")).toHaveLength(1)
})

test("at most 8 generations run at once and all sessions still complete", async () => {
	let live = 0
	let max = 0
	const f = fakeHost({
		generate: async () => {
			max = Math.max(max, ++live)
			await sleep(10)
			live--
			return "pytest"
		},
	})
	const p = start(f.host)
	for (let i = 0; i < 20; i++) f.push(ok(`s${i}`, "/a"))
	await p.idle()
	expect(max).toBe(8)
	expect(f.emitted).toHaveLength(20)
})

test("logs carry outcome, model, ms and lengths but never transcript or suggestion text", async () => {
	const f = fakeHost({ generate: async () => "use pytest, obviously" })
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await p.idle()
	const out = f.logs.filter((l) => l.msg === "outcome")
	expect(out).toHaveLength(1)
	expect(out[0]?.meta).toMatchObject({
		outcome: "ok",
		model: "p/m",
		chars: 21,
		turn: 1,
	})
	const all = JSON.stringify(f.logs)
	for (const t of TURNS) expect(all).not.toContain(t.text)
	expect(all).not.toContain("obviously")
})
