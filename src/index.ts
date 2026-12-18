import { Plugin } from "@opencode/plugin"
import { parseOptions } from "./core/options"
import type { Suggestion, Turn } from "./core/types"
import { Predictions } from "./rpc"
import {
	type Host,
	type HostEvent,
	type Predictor,
	startPredictor,
} from "./server/predictor"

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

		let predictor: Predictor | undefined
		const registration = await ctx.rpc.register(Predictions, {
			// "" / 0 means no suggestion.
			async latest(input) {
				const id =
					typeof input === "object" &&
					input !== null &&
					"sessionID" in input &&
					typeof input.sessionID === "string"
						? input.sessionID
						: ""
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
			async *events(signal) {
				for await (const e of ctx.event.subscribe({
					types: EVENT_TYPES,
					signal,
				})) {
					const out: HostEvent = { type: e.type, sessionID: e.data.sessionID }
					if (e.location?.directory !== undefined)
						out.directory = e.location.directory
					yield out
				}
			},
			async sessionDirectory(sessionID, signal) {
				const s = await ctx.session.get({ sessionID }, { signal })
				return s.location.directory
			},
			async context(sessionID, signal) {
				const turns: Turn[] = []
				for (const m of await ctx.session.context({ sessionID }, { signal })) {
					if (m.type === "user") turns.push({ role: "user", text: m.text })
					else if (m.type === "assistant") {
						// Text parts only: no reasoning, no tool calls.
						let text = ""
						for (const c of m.content) if (c.type === "text") text += c.text
						turns.push({ role: "assistant", text })
					}
				}
				return turns
			},
			async generate(prompt, model, signal) {
				const r = await ctx.experimental.generate.text(
					{ model: { providerID: model.providerID, id: model.id }, prompt },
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
