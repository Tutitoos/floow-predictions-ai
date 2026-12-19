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
	const generateWaiters: { n: number; resolve: () => void }[] = []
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
		// Not async: hands back the test's own promise so its settle order is exactly what the test sets up.
		generate: (prompt, model, signal) => {
			prompts.push(prompt)
			signals.push(signal)
			for (const w of generateWaiters) if (prompts.length >= w.n) w.resolve()
			return cfg.generate?.(prompt, model, signal) ?? Promise.resolve("pytest")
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
		/** Resolves once `host.generate` has been called n times. */
		whenGenerates(n: number): Promise<void> {
			if (prompts.length >= n) return Promise.resolve()
			const { promise, resolve } = Promise.withResolvers<void>()
			generateWaiters.push({ n, resolve })
			return promise
		},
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

// One macrotask: every pending microtask chain (events, claims, aborts) has settled when it returns.
const tick = () => sleep(0)

// generate calls that all block until release(); tracks live and peak concurrency.
function gated() {
	const hold = Promise.withResolvers<void>()
	let live = 0
	let max = 0
	return {
		generate: async () => {
			max = Math.max(max, ++live)
			await hold.promise
			live--
			return "pytest"
		},
		release: () => hold.resolve(),
		live: () => live,
		max: () => max,
	}
}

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

test("quota failure then a stalled Gemini still leave time for Terra Fast", async () => {
	const tried: string[] = []
	const f = fakeHost({
		generate: async (_, model) => {
			tried.push(`${model.providerID}/${model.id}`)
			if (tried.length === 1) throw new Error("quota")
			if (tried.length === 2) return new Promise<string>(() => {})
			return "pytest"
		},
	})
	const p = start(f.host, { ...DEFAULTS, timeoutMs: 300 })
	f.push(ok("fallback", "/a"))
	await p.idle()
	expect(tried).toEqual([
		"google/gemini-2.5-flash-lite",
		"google/gemini-3-flash-preview",
		"openai/gpt-6.1-terra-fast",
	])
	expect(f.signals[1]?.aborted).toBe(true)
	expect(p.latest("fallback")?.text).toBe("pytest")
})

test("Haiku is tried last when Terra also returns no suggestion", async () => {
	const tried: string[] = []
	const f = fakeHost({
		generate: async (_, model) => {
			tried.push(`${model.providerID}/${model.id}`)
			return model.id === "haiku" ? "pytest" : "NONE"
		},
	})
	const p = start(f.host, DEFAULTS)
	f.push(ok("last-resort", "/a"))
	await p.idle()
	expect(tried).toEqual([
		"google/gemini-2.5-flash-lite",
		"google/gemini-3-flash-preview",
		"openai/gpt-6.1-terra-fast",
		"claude-agent/haiku",
	])
	expect(p.latest("last-resort")?.text).toBe("pytest")
})

test("context fetching spends the same deadline as prediction", async () => {
	const f = fakeHost({
		context: async () => {
			await sleep(40)
			return TURNS
		},
	})
	const p = start(f.host, opts({ timeoutMs: 10 }))
	f.push(ok("slow-context", "/a"))
	await p.idle()
	expect(f.prompts).toEqual([])
	expect(f.emitted).toEqual([])
	expect(p.latest("slow-context")).toBeUndefined()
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
	const hold = Promise.withResolvers<string>()
	const a = fakeHost({ generate: () => hold.promise })
	const b = fakeHost({ generate: () => hold.promise })
	const pa = start(a.host)
	const pb = start(b.host)
	for (const f of [a, b]) f.push(ok("s1", "/a"))
	await tick() // both predictors have tried to claim; the winner is blocked in generate
	hold.resolve("pytest")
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
	await f.whenGenerates(1)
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
	await f.whenGenerates(2) // the second generation hangs too; afterEach stops it
	expect(f.signals).toHaveLength(2)
})

test("started then succeeded: turn 2 is produced even if the first run holds its claim a bit", async () => {
	let calls = 0
	const hold = Promise.withResolvers<void>()
	const entered = Promise.withResolvers<void>()
	const f = fakeHost({
		// First run ignores the abort signal in context(), holding its global claim until released.
		context: async () => {
			if (++calls === 1) {
				entered.resolve()
				await hold.promise
			}
			return TURNS
		},
	})
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await entered.promise
	f.push({
		type: "session.execution.started",
		sessionID: "s1",
		directory: "/a",
	})
	f.push(ok("s1", "/a"))
	await tick() // turn 2 is queued behind the first run, which still holds the claim
	hold.resolve()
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
	await tick()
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
	await tick()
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
	await tick()
	expect(f.logs.filter((l) => l.level === "warn")).toHaveLength(1)
})

test("at most 8 generations run at once and all sessions still complete", async () => {
	const g = gated()
	const f = fakeHost({ generate: g.generate })
	const p = start(f.host)
	for (let i = 0; i < 20; i++) f.push(ok(`s${i}`, "/a"))
	await tick()
	expect(g.live()).toBe(8)
	g.release()
	await p.idle()
	expect(g.max()).toBe(8)
	expect(f.emitted).toHaveLength(20)
})

test("the cap is process-wide: two predictors on two directories share 8 slots", async () => {
	const g = gated()
	const a = fakeHost({ directory: "/a", generate: g.generate })
	const b = fakeHost({ directory: "/b", generate: g.generate })
	const pa = start(a.host)
	const pb = start(b.host)
	for (let i = 0; i < 10; i++) {
		a.push(ok(`a${i}`, "/a"))
		b.push(ok(`b${i}`, "/b"))
	}
	await tick()
	expect(g.live()).toBe(8)
	g.release()
	await Promise.all([pa.idle(), pb.idle()])
	expect(g.max()).toBe(8)
	expect(a.emitted.length + b.emitted.length).toBe(20)
})

test("a generate that resolves in the tick its signal aborts is stale: nothing emitted or stored", async () => {
	const out = Promise.withResolvers<string>()
	const f = fakeHost({ generate: () => out.promise })
	const p = start(f.host)
	f.push(ok("s1", "/a"))
	await f.whenGenerates(1)
	// Same tick: the provider answers and the turn is cancelled, so runChain still returns text.
	out.resolve("late text")
	p.stop()
	await p.idle()
	expect(f.emitted).toEqual([])
	expect(p.latest("s1")).toBeUndefined()
	const line = f.logs.find((l) => l.msg === "outcome")
	expect(line?.meta).toMatchObject({ outcome: "stale", chars: 0 })
})

test("debug explains each fallback without leaking provider or prompt text", async () => {
	const f = fakeHost({
		generate: async (_, model) => {
			if (model.id === "a")
				throw new Error("secret", {
					cause: {
						reason: "rate_limit",
						status: 429,
						message:
							"Quota exceeded: generate_content_free_tier_requests secret",
					},
				})
			if (model.id === "b") throw { reason: "secret", message: "secret" }
			if (model.id === "c") return "NONE"
			return "secret"
		},
	})
	const models = ["a", "b", "c", "d"].map((id) => ({ providerID: "p", id }))
	const p = start(f.host, opts({ models }))
	f.push(ok("trace", "/a"))
	await p.idle()
	const attempts = f.logs.filter((l) => l.msg === "attempt")
	expect(attempts.map((l) => l.meta)).toMatchObject([
		{ model: "p/a", outcome: "error", reason: "free_tier_quota", status: 429 },
		{ model: "p/b", outcome: "error", reason: "unknown" },
		{ model: "p/c", outcome: "empty", reason: "none" },
		{ model: "p/d", outcome: "ok", ms: expect.any(Number) },
	])
	expect(JSON.stringify(f.logs)).not.toContain("secret")
})

test("a model with exhausted quota is skipped on later turns", async () => {
	const calls: string[] = []
	const f = fakeHost({
		generate: async (_, model) => {
			calls.push(model.id)
			if (model.id === "a")
				throw { message: "generate_content_free_tier_requests" }
			return "hola"
		},
	})
	const models = ["a", "b"].map((id) => ({ providerID: "p", id }))
	const p = start(f.host, opts({ models }))
	f.push(ok("q1", "/a"))
	await p.idle()
	f.push(ok("q2", "/a"))
	await p.idle()
	expect(calls).toEqual(["a", "b", "b"])
})

test("a usage limit cools a model down but a bare 429 only briefly", async () => {
	const calls: string[] = []
	const f = fakeHost({
		generate: async (_, model) => {
			calls.push(model.id)
			if (model.id === "a")
				throw {
					reason: "rate_limit",
					status: 429,
					message: "The usage limit has been reached",
				}
			if (model.id === "b")
				throw { reason: "rate_limit", status: 429, message: "slow down" }
			return "hola"
		},
	})
	const models = ["a", "b", "c"].map((id) => ({ providerID: "p", id }))
	const p = start(f.host, opts({ models, debug: true }))
	f.push(ok("u1", "/a"))
	await p.idle()
	expect(
		f.logs.filter((l) => l.msg === "attempt").map((l) => l.meta),
	).toMatchObject([
		{ model: "p/a", reason: "usage_limit" },
		{ model: "p/b", reason: "rate_limit" },
		{ model: "p/c", outcome: "ok" },
	])
	f.push(ok("u2", "/a"))
	await p.idle()
	expect(calls).toEqual(["a", "b", "c", "c"])
})

test("a bare 429 is retried after its cooldown", async () => {
	const calls: string[] = []
	const f = fakeHost({
		generate: async (_, model) => {
			calls.push(model.id)
			if (model.id === "a")
				throw { reason: "rate_limit", status: 429, message: "slow down" }
			return "hola"
		},
	})
	const models = ["a", "b"].map((id) => ({ providerID: "p", id }))
	const p = start(f.host, opts({ models }))
	const now = Date.now
	try {
		f.push(ok("r1", "/a"))
		await p.idle()
		Date.now = () => now() + 61_000
		f.push(ok("r2", "/a"))
		await p.idle()
	} finally {
		Date.now = now
	}
	expect(calls).toEqual(["a", "b", "a", "b"])
})

function memoryStore(initial: Record<string, number> = {}) {
	const saved: Record<string, number>[] = []
	return {
		saved,
		cooldowns: {
			load: async () => initial,
			save: async (entries: Record<string, number>) => {
				saved.push(entries)
			},
		},
	}
}

test("a cooldown is saved and a restarted predictor still skips the model", async () => {
	const calls: string[] = []
	const generate = async (_: unknown, model: { id: string }) => {
		calls.push(model.id)
		if (model.id === "a")
			throw { message: "generate_content_free_tier_requests" }
		return "hola"
	}
	const models = ["a", "b"].map((id) => ({ providerID: "p", id }))
	const store = memoryStore()
	const f1 = fakeHost({ generate })
	const p1 = start({ ...f1.host, cooldowns: store.cooldowns }, opts({ models }))
	f1.push(ok("c1", "/a"))
	await p1.idle()
	expect(store.saved).toHaveLength(1)
	expect(Object.keys(store.saved[0] ?? {})).toEqual(["p/a"])
	p1.stop()

	const f2 = fakeHost({ generate })
	const p2 = start(
		{ ...f2.host, cooldowns: memoryStore(store.saved[0]).cooldowns },
		opts({ models }),
	)
	f2.push(ok("c2", "/a"))
	await p2.idle()
	expect(calls).toEqual(["a", "b", "b"])
})

test("expired or unknown stored cooldowns are ignored and a failing store never breaks predictions", async () => {
	const calls: string[] = []
	const generate = async (_: unknown, model: { id: string }) => {
		calls.push(model.id)
		return "hola"
	}
	const models = ["a", "b"].map((id) => ({ providerID: "p", id }))
	const f = fakeHost({ generate })
	const stale = memoryStore({
		"p/a": Date.now() - 1,
		"p/zzz": Date.now() + 1e9,
	})
	const p = start({ ...f.host, cooldowns: stale.cooldowns }, opts({ models }))
	f.push(ok("e1", "/a"))
	await p.idle()
	expect(calls).toEqual(["a"])

	const broken = fakeHost({ generate })
	const failing = {
		load: async () => Promise.reject(new Error("secret")),
		save: async () => Promise.reject(new Error("secret")),
	}
	const q = start({ ...broken.host, cooldowns: failing }, opts({ models }))
	broken.push(ok("e2", "/a"))
	await q.idle()
	expect(calls).toEqual(["a", "a"])
	expect(broken.logs.some((l) => JSON.stringify(l).includes("secret"))).toBe(
		false,
	)
})

test("predictNow generates for the last turn, shows it and replaces an earlier suggestion", async () => {
	let n = 0
	const f = fakeHost({ generate: async () => `respuesta ${++n}` })
	const p = start(f.host)
	f.push(ok("m1", "/a"))
	await p.idle()
	expect(p.latest("m1")).toMatchObject({ turn: 1, text: "respuesta 1" })
	expect(await p.predictNow("m1")).toBe("shown")
	expect(p.latest("m1")).toMatchObject({ turn: 2, text: "respuesta 2" })
	expect(f.emitted.at(-1)).toMatchObject({
		name: "suggestion",
		data: { turn: 2 },
	})
})

test("predictNow while a generation is running answers busy and starts nothing", async () => {
	const g = gated()
	const f = fakeHost({ generate: g.generate })
	const p = start(f.host)
	f.push(ok("busy", "/a"))
	await f.whenGenerates(1)
	expect(await p.predictNow("busy")).toBe("busy")
	g.release()
	await p.idle()
	expect(f.prompts).toHaveLength(1)
	expect(await p.predictNow("busy")).toBe("shown")
})

test("predictNow keeps the current suggestion when the model has nothing to say", async () => {
	let answer = "primera"
	const f = fakeHost({ generate: async () => answer })
	const p = start(f.host)
	f.push(ok("keep", "/a"))
	await p.idle()
	answer = "NONE"
	expect(await p.predictNow("keep")).toBe("none")
	expect(p.latest("keep")).toMatchObject({ text: "primera" })
})

test("predictNow answers disabled and generates nothing when the plugin is off", async () => {
	const f = fakeHost()
	const p = start(f.host, opts({ enabled: false }))
	expect(await p.predictNow("off")).toBe("disabled")
	expect(f.prompts).toEqual([])
})

test("predictNow ignores a session that belongs to another directory", async () => {
	const f = fakeHost({ sessionDirectory: async () => "/elsewhere" })
	const p = start(f.host)
	expect(await p.predictNow("foreign")).toBe("none")
	expect(f.prompts).toEqual([])
})

test("a transient error does not cool a model down", async () => {
	const calls: string[] = []
	const f = fakeHost({
		generate: async (_, model) => {
			calls.push(model.id)
			if (model.id === "a") throw new Error("boom")
			return "hola"
		},
	})
	const models = ["a", "b"].map((id) => ({ providerID: "p", id }))
	const p = start(f.host, opts({ models }))
	f.push(ok("t1", "/a"))
	await p.idle()
	f.push(ok("t2", "/a"))
	await p.idle()
	expect(calls).toEqual(["a", "b", "a", "b"])
})

test("debug off keeps failed attempts silent", async () => {
	const f = fakeHost({
		generate: async () => Promise.reject(new Error("secret")),
	})
	const p = start(f.host, opts({ debug: false }))
	f.push(ok("silent", "/a"))
	await p.idle()
	expect(f.logs).toEqual([])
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
