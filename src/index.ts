import { Plugin } from "@opencode/plugin"
import { parseOptions } from "./core/options"
import type { Suggestion } from "./core/types"
import { Predictions } from "./rpc"
import {
	toCooldowns,
	toDirectory,
	toHostEvent,
	toTurns,
} from "./server/mapping"
import { type Host, type Predictor, startPredictor } from "./server/predictor"

const variants: Record<string, string> = {
	"google/gemini-2.5-flash-lite": "none",
	"google/gemini-3-flash-preview": "minimal",
	"openai/gpt-6.1-terra-fast": "none",
	"claude-agent/haiku": "low",
}

const COOLDOWN_KEY = "cooldowns"

// RPC input is external data: anything but a string sessionID means "no session".
const sessionIdOf = (input: unknown): string =>
	typeof input === "object" &&
	input !== null &&
	"sessionID" in input &&
	typeof input.sessionID === "string"
		? input.sessionID
		: ""

const EVENT_TYPES = [
	"session.execution.started",
	"session.execution.succeeded",
	"session.deleted",
	"session.compaction.started",
	"session.revert.staged",
	"session.revert.committed",
] as const

export default Plugin.define({
	id: "floow-predictions-ai",
	async setup(ctx) {
		const { options, warnings } = parseOptions(ctx.options)
		// stderr only: stdout may carry protocol traffic. Callers never pass transcript or suggestion text.
		const log: Host["log"] = (level, msg, meta) => {
			console.error(
				`[floow-predictions-ai] ${level} ${msg}${meta ? ` ${JSON.stringify(meta)}` : ""}`,
			)
		}
		for (const w of warnings) log("warn", `options: ${w}`)

		// Registered even when disabled, so clients get {text:"",turn:0} rather than a missing-method error.
		let predictor: Predictor | undefined
		const registration = await ctx.rpc.register(Predictions, {
			async predict(input) {
				const id = sessionIdOf(input)
				return {
					status:
						id === ""
							? "none"
							: ((await predictor?.predictNow(id)) ?? "disabled"),
				}
			},
			// "" / 0 means no suggestion.
			async latest(input) {
				const id = sessionIdOf(input)
				const s = predictor?.latest(id)
				return { text: s?.text ?? "", turn: s?.turn ?? 0 }
			},
		})

		// Rebuilt field by field so only the contract fields leave the process.
		function emit(name: "suggestion", data: Suggestion): Promise<void>
		function emit(name: "cleared", data: { sessionID: string }): Promise<void>
		function emit(
			_name: "suggestion" | "cleared",
			data: Suggestion | { sessionID: string },
		): Promise<void> {
			if ("text" in data)
				return registration.events.emit("suggestion", {
					sessionID: data.sessionID,
					turn: data.turn,
					text: data.text,
				})
			return registration.events.emit("cleared", { sessionID: data.sessionID })
		}

		const host: Host = {
			directory: ctx.location.directory,
			cooldowns: {
				async load() {
					return toCooldowns(await ctx.storage.get(COOLDOWN_KEY))
				},
				save: (entries) => ctx.storage.set(COOLDOWN_KEY, entries),
			},
			async *events(signal) {
				for await (const e of ctx.event.subscribe({
					types: EVENT_TYPES,
					signal,
				})) {
					const out = toHostEvent(e)
					if (out) yield out
				}
			},
			async sessionDirectory(sessionID, signal) {
				const s = await ctx.session.get({ sessionID }, { signal })
				return toDirectory(s)
			},
			async context(sessionID, signal) {
				return toTurns(await ctx.session.context({ sessionID }, { signal }))
			},
			async generate(prompt, model, signal) {
				const variant = variants[`${model.providerID}/${model.id}`]
				const r = await ctx.experimental.generate.text(
					{ model: variant ? { ...model, variant } : model, prompt },
					{ signal },
				)
				return r.text
			},
			emit,
			log,
		}

		predictor = startPredictor(host, options)
		return async () => {
			predictor?.stop()
			await registration.dispose()
		}
	},
})
