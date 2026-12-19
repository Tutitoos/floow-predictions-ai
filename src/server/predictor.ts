import { setTimeout as sleep } from "node:timers/promises"
import { runChain } from "../core/chain"
import type { PredictStatus } from "../core/predict"
import { buildPrompt } from "../core/prompt"
import { parseSuggestion } from "../core/sanitize"
import { buildTranscript } from "../core/transcript"
import {
	claimGlobal,
	releaseGlobal,
	SuggestionStore,
	TurnGate,
} from "../core/turns"
import type { ModelRef, Options, Suggestion, Turn } from "../core/types"

export type HostEvent = {
	type: string
	sessionID?: string
	directory?: string
}

/** Survives restarts: model key to the epoch ms until which it is skipped. */
export interface CooldownStore {
	load(): Promise<Record<string, number>>
	save(entries: Record<string, number>): Promise<void>
}

export interface Host {
	directory: string
	cooldowns?: CooldownStore
	events(signal: AbortSignal): AsyncIterable<HostEvent>
	sessionDirectory(
		sessionID: string,
		signal: AbortSignal,
	): Promise<string | undefined>
	context(sessionID: string, signal: AbortSignal): Promise<Turn[]>
	generate(
		prompt: string,
		model: ModelRef,
		signal: AbortSignal,
	): Promise<string>
	emit(name: "suggestion", data: Suggestion): Promise<void>
	emit(name: "cleared", data: { sessionID: string }): Promise<void>
	log(
		level: "debug" | "warn",
		msg: string,
		meta?: Record<string, string | number | boolean>,
	): void
}

export interface Predictor {
	latest(sessionID: string): Suggestion | undefined
	/** Runs a prediction now unless one is already queued or running for the session. */
	predictNow(sessionID: string): Promise<PredictStatus>
	stop(): void
	/** Test hook: resolves once no per-session work is in flight. */
	idle(): Promise<void>
}

const CLEAR_EVENTS: ReadonlySet<string> = new Set([
	"session.execution.started",
	"session.deleted",
	"session.compaction.started",
	"session.revert.staged",
	"session.revert.committed",
])
const MAX_IN_FLIGHT = 8
const MAX_TURN_COUNTERS = 1000
// A model that fails with one of these reasons is skipped for this long, then probed again.
const HOUR_MS = 60 * 60 * 1000
const COOLDOWN_MS: ReadonlyMap<string, number> = new Map([
	["free_tier_quota", HOUR_MS],
	["quota", HOUR_MS],
	["usage_limit", HOUR_MS],
	["rate_limit", 60 * 1000],
])

// Process-wide cap on generations. Excess runs wait in FIFO order; an aborted waiter leaves the queue.
class Slots {
	private used = 0
	private readonly waiting: Array<() => void> = []

	constructor(private readonly max: number) {}

	async acquire(signal: AbortSignal): Promise<boolean> {
		if (signal.aborted) return false
		if (this.used < this.max) {
			this.used++
			return true
		}
		const { promise, resolve } = Promise.withResolvers<boolean>()
		const grant = () => {
			signal.removeEventListener("abort", onAbort)
			resolve(true) // the slot is handed over: `used` stays counted
		}
		const onAbort = () => {
			const i = this.waiting.indexOf(grant)
			if (i >= 0) this.waiting.splice(i, 1)
			resolve(false)
		}
		this.waiting.push(grant)
		signal.addEventListener("abort", onAbort, { once: true })
		return promise
	}

	release(): void {
		const next = this.waiting.shift()
		if (next) next()
		else this.used--
	}
}

const SLOTS = Symbol.for("floow-predictions-ai.slots")

// One instance per process (like the global claim): a server loading the plugin per project shares the cap.
function sharedSlots(): Slots {
	const cur: unknown = Reflect.get(globalThis, SLOTS)
	if (cur instanceof Slots) return cur
	const created = new Slots(MAX_IN_FLIGHT)
	Reflect.set(globalThis, SLOTS, created)
	return created
}

const errName = (e: unknown): string => (e instanceof Error ? e.name : typeof e)

export function startPredictor(host: Host, options: Options): Predictor {
	if (!options.enabled)
		return {
			latest: () => undefined,
			predictNow: async () => "disabled",
			stop() {},
			idle: async () => {},
		}

	const store = new SuggestionStore()
	const gate = new TurnGate()
	const slots = sharedSlots()
	const loop = new AbortController()
	const chains = new Map<string, Promise<void>>()
	const counters = new Map<string, number>()
	const exhausted = new Map<string, number>()

	const key = (m: ModelRef) => `${m.providerID}/${m.id}`
	// Only entries for configured models that have not expired yet are kept.
	const snapshot = (): Record<string, number> => {
		const now = Date.now()
		const out: Record<string, number> = {}
		for (const m of options.models) {
			const until = exhausted.get(key(m))
			if (until !== undefined && until > now) out[key(m)] = until
		}
		return out
	}
	const loaded: Promise<void> = host.cooldowns
		? host.cooldowns.load().then(
				(entries) => {
					const stored = new Map(Object.entries(entries))
					for (const m of options.models) {
						const until = stored.get(key(m))
						if (typeof until === "number" && Number.isFinite(until))
							exhausted.set(key(m), Math.max(until, exhausted.get(key(m)) ?? 0))
					}
				},
				(e) => warn("cooldown load failed", e),
			)
		: Promise.resolve()

	const log: Host["log"] = (level, msg, meta) => {
		if (level === "debug" && !options.debug) return
		try {
			host.log(level, msg, meta)
		} catch {}
	}
	const warn = (msg: string, e: unknown, signal?: AbortSignal) => {
		if (signal?.aborted) return
		log("warn", msg, { error: errName(e) })
	}

	// Per-session FIFO: a new turn starts only after the previous run released its claim.
	const enqueue = (sessionID: string, fn: () => Promise<void>) => {
		const p = (chains.get(sessionID) ?? Promise.resolve()).then(fn)
		chains.set(sessionID, p)
		void p
			.catch(() => {})
			.finally(() => {
				if (chains.get(sessionID) === p) chains.delete(sessionID)
			})
	}

	const nextTurn = (sessionID: string): number => {
		const turn = (counters.get(sessionID) ?? 0) + 1
		counters.delete(sessionID)
		counters.set(sessionID, turn)
		if (counters.size > MAX_TURN_COUNTERS) {
			const oldest = counters.keys().next()
			if (!oldest.done) counters.delete(oldest.value)
		}
		return turn
	}

	async function generateFor(
		sessionID: string,
		turn: number,
		token: number,
		signal: AbortSignal,
	): Promise<void> {
		const turns = await host.context(sessionID, signal)
		if (signal.aborted) return
		const transcript = buildTranscript(turns, options)
		if (transcript === "") {
			log("debug", "outcome", { outcome: "no-context", turn })
			return
		}
		const prompt = buildPrompt(transcript, options.maxSuggestionChars)
		await loaded
		const now = Date.now()
		const usable = options.models.filter(
			(m) => (exhausted.get(key(m)) ?? 0) <= now,
		)
		// If every model is cooling down, probe them all rather than predict nothing.
		const models = usable.length > 0 ? usable : options.models
		const startedAt = performance.now()
		const result = await runChain(
			models,
			(model, s) => host.generate(prompt, model, s),
			(raw) => parseSuggestion(raw, options.maxSuggestionChars),
			signal,
			Math.floor(options.timeoutMs / models.length),
		)
		let cooled = false
		for (const a of result.attempts) {
			const cooldown = a.reason && COOLDOWN_MS.get(a.reason)
			if (cooldown) {
				exhausted.set(key(a.model), now + cooldown)
				cooled = true
			}
		}
		if (cooled)
			host.cooldowns
				?.save(snapshot())
				.catch((e) => warn("cooldown save failed", e))
		if (options.debug) {
			for (const [index, attempt] of result.attempts.entries()) {
				log("debug", "attempt", {
					turn,
					index: index + 1,
					model: `${attempt.model.providerID}/${attempt.model.id}`,
					ms: Math.round(attempt.ms),
					outcome: attempt.outcome,
					...(attempt.reason && { reason: attempt.reason }),
					...(attempt.status && { status: attempt.status }),
				})
			}
		}
		const last = result.attempts.at(-1)
		const ms = Math.round(performance.now() - startedAt)
		const model = result.model ?? last?.model
		// runChain can still return text when generate settles in the tick the signal aborts.
		const current = gate.isCurrent(sessionID, token) && !signal.aborted
		const text = current ? result.text : undefined
		log("debug", "outcome", {
			outcome:
				result.text !== undefined
					? current
						? "ok"
						: "stale"
					: (last?.outcome ?? "aborted"),
			model: model ? `${model.providerID}/${model.id}` : "none",
			ms,
			chars: text?.length ?? 0,
			turn,
		})
		if (text === undefined) return
		const suggestion = { sessionID, turn, text }
		store.set(suggestion)
		await host.emit("suggestion", suggestion)
	}

	async function run(
		event: HostEvent,
		sessionID: string,
		turn: number,
		token: number,
		signal: AbortSignal,
	): Promise<void> {
		try {
			if (signal.aborted) return
			const dir =
				event.directory ?? (await host.sessionDirectory(sessionID, signal))
			if (dir !== host.directory) return
			if (!(await slots.acquire(signal))) return
			try {
				if (!claimGlobal(sessionID)) return
				try {
					await generateFor(sessionID, turn, token, signal)
				} finally {
					releaseGlobal(sessionID)
				}
			} finally {
				slots.release()
			}
		} catch (e) {
			warn("turn failed", e, signal)
		} finally {
			gate.finish(sessionID, token)
		}
	}

	const clear = (event: HostEvent, sessionID: string) => {
		const known = counters.has(sessionID) || store.get(sessionID) !== undefined
		gate.cancel(sessionID)
		store.delete(sessionID)
		if (event.type === "session.deleted") counters.delete(sessionID)
		if (!known) return
		enqueue(sessionID, async () => {
			try {
				await host.emit("cleared", { sessionID })
			} catch (e) {
				warn("emit failed", e, loop.signal)
			}
		})
	}

	const dispatch = (event: HostEvent) => {
		const sessionID = event.sessionID
		if (typeof sessionID !== "string" || sessionID === "") return
		if (CLEAR_EVENTS.has(event.type)) return clear(event, sessionID)
		if (event.type !== "session.execution.succeeded") return
		if (event.directory !== undefined && event.directory !== host.directory)
			return
		const turn = nextTurn(sessionID)
		const { token, signal: turnSignal } = gate.start(sessionID)
		// Queueing, context and every model share one deadline.
		const signal = AbortSignal.any([
			turnSignal,
			AbortSignal.timeout(options.timeoutMs),
		])
		enqueue(sessionID, () => run(event, sessionID, turn, token, signal))
	}

	void (async () => {
		try {
			for await (const event of host.events(loop.signal)) {
				try {
					dispatch(event)
				} catch (e) {
					warn("event failed", e)
				}
			}
			if (!loop.signal.aborted) log("warn", "event stream ended")
		} catch (e) {
			warn("event stream failed", e, loop.signal)
		}
	})()

	return {
		latest: (sessionID) => store.get(sessionID),
		async predictNow(sessionID) {
			if (gate.busy(sessionID)) return "busy"
			const turn = nextTurn(sessionID)
			const { token, signal: turnSignal } = gate.start(sessionID)
			const signal = AbortSignal.any([
				turnSignal,
				AbortSignal.timeout(options.timeoutMs),
			])
			const done = Promise.withResolvers<void>()
			enqueue(sessionID, async () => {
				try {
					await run(
						{ type: "predict", sessionID },
						sessionID,
						turn,
						token,
						signal,
					)
				} finally {
					done.resolve()
				}
			})
			await done.promise
			return store.get(sessionID)?.turn === turn ? "shown" : "none"
		},
		stop() {
			loop.abort()
			gate.cancelAll()
		},
		async idle() {
			await sleep(0) // let queued events reach dispatch
			while (chains.size > 0) await Promise.all([...chains.values()])
		},
	}
}
