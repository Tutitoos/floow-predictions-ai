import { Plugin } from "@opencode/plugin/tui"
import { createGhostController } from "./core/controller"
import {
	type PredictStatus,
	parsePredictStatus,
	predictNotice,
} from "./core/predict"
import { parseLatest, parseRpcEvent } from "./core/rpc-event"
import { Predictions } from "./rpc"
import { isPromptEditor } from "./tui/editor"
import { createPlaceholderPainter, type EditorLike } from "./tui/placeholder"

// Single server: the controller only needs a constant to route events and fetches.
const SERVER = "tui"

export default Plugin.define({
	id: "floow-predictions-ai.tui",
	setup(context) {
		const rpc = context.client.rpc(Predictions)
		const painter = createPlaceholderPainter("Tab")
		let disposed = false
		let ghost: string | undefined
		let painted: EditorLike | undefined // the one editor holding our placeholder

		const focused = () => {
			const e: unknown = context.renderer.currentFocusedEditor
			return isPromptEditor(e) ? e : undefined
		}
		const sessionID = () => {
			const r = context.ui.router.current()
			return r.type === "session" ? r.sessionID : undefined
		}
		// Permission and form answers are textareas too: never write into them.
		const blocked = (id: string) =>
			context.data.session
				.family(id)
				.some(
					(s) =>
						(context.data.session.permission.list(s)?.length ?? 0) > 0 ||
						(context.data.session.form.list(s)?.length ?? 0) > 0,
				)

		// Single owner of `painted`: the painter has one `original` slot, so the previous editor is
		// always restored before another one is painted.
		function paint(ed: EditorLike | undefined) {
			if (painted && painted !== ed) {
				try {
					painter.restore(painted)
				} catch {} // a destroyed previous editor must not block the next one
			}
			painted = ed
			if (ed) painter.paint(ed, ghost)
		}

		// After dispose nothing reads the context or writes to an editor.
		const controller = createGhostController({
			text: () => (disposed ? "" : (focused()?.plainText ?? "")),
			active() {
				if (disposed) return false
				const id = sessionID()
				return (
					focused() !== undefined &&
					context.keymap.mode.current() === "base" &&
					id !== undefined &&
					!blocked(id)
				)
			},
			setGhost(text) {
				ghost = text
				if (!disposed) paint(focused())
			},
			clearGhost() {
				ghost = undefined
				if (!disposed) paint(focused())
			},
			insert: (text) => {
				if (!disposed) focused()?.insertText(text)
			},
			routed() {
				const id = disposed ? undefined : sessionID()
				return id === undefined
					? undefined
					: { serverID: SERVER, sessionID: id }
			},
			async fetchLatest(_serverID, id) {
				const res = parseLatest(await rpc.latest({ sessionID: id }), id)
				return disposed ? undefined : res
			},
		})
		// The async entry points reject only when the host objects throw: fail closed.
		const quiet = (p: Promise<void>) => {
			p.catch(() => {})
		}

		// `/predict`: ask the server now. The ghost arrives through the usual suggestion event; only a
		// miss needs a notice. Never rejects.
		async function predictNow(): Promise<void> {
			const id = sessionID()
			if (disposed || id === undefined) return
			let status: PredictStatus | undefined
			try {
				status = parsePredictStatus(await rpc.predict({ sessionID: id }))
			} catch {
				status = undefined
			}
			const notice = predictNotice(status)
			if (disposed || !notice) return
			try {
				context.ui.toast.show(notice)
			} catch {}
		}

		const offs: (() => void)[] = []
		const onEvent = (e: unknown) => {
			if (disposed) return
			const ev = parseRpcEvent(e, SERVER)
			if (ev) controller.onEvent(ev)
		}
		offs.push(
			rpc.events.on("suggestion", onEvent),
			rpc.events.on("cleared", onEvent),
			// A reconnect may follow a server restart: drop stale ghosts and ask again.
			context.data.on("server.connected", () => {
				if (!disposed) quiet(controller.onReconnected())
			}),
		)
		// The prompt may now be covered by a dialog textarea (or uncovered again).
		for (const type of [
			"permission.asked",
			"permission.replied",
			"form.created",
			"form.replied",
			"form.cancelled",
		] as const)
			offs.push(
				context.data.on(type, () => {
					if (!disposed) controller.onFocusChanged()
				}),
			)

		// The host rewrites the placeholder from its own reactive state, and the router and the
		// editor have no change events for plugins (none in the 2.6.3 types: the renderer is typed
		// by an optional peer): reconcile on frames. Without a held suggestion a frame is a few
		// compares. With one, `plainText` is read once per frame to notice edits.
		let lastSession: string | undefined
		let lastEditor: EditorLike | undefined
		let lastText: string | undefined // undefined: not tracked yet
		const onFrame = () => {
			if (disposed) return
			try {
				const id = sessionID()
				if (id !== lastSession) {
					lastSession = id
					quiet(controller.onRouteChanged())
				}
				const ed = focused()
				if (ed !== lastEditor) {
					lastEditor = ed
					lastText = undefined
					// paint() tolerates a destroyed previous editor, so onFocusChanged always runs.
					paint(ed)
					controller.onFocusChanged()
				}
				if (!controller.hasSuggestion()) lastText = undefined
				else if (ed) {
					const t = ed.plainText
					if (lastText === undefined) lastText = t
					else if (t !== lastText) {
						lastText = t
						controller.onTextChanged()
					}
				}
				if (ed && ghost !== undefined) painter.paint(ed, ghost)
			} catch {
				// A throwing host getter must not escape the render loop: no ghost, and nothing
				// left for Tab to insert. Every step is isolated so this block cannot throw.
				ghost = undefined
				try {
					controller.drop()
				} catch {}
				try {
					if (painted) painter.restore(painted)
				} catch {}
				painted = undefined
			}
		}
		context.renderer.on("frame", onFrame)

		// Keymap layers need a live Solid owner: the always-mounted `app` slot provides one. Disabled
		// while there is no ghost (and `run` yields), so Tab keeps its host behavior.
		offs.push(
			context.ui.slot({
				append: "app",
				render() {
					context.keymap.layer(() => ({
						priority: 1000,
						commands: [
							{
								id: "floow-predictions-ai.accept",
								title: "Accept predicted prompt",
								bind: "tab",
								enabled: () => !disposed && controller.canAccept(),
								run: () => (controller.accept() ? undefined : false),
							},
						],
					}))
					// The host registers its own palette and slash commands in a global layer: in the
					// default (base) mode they vanish while the palette or a dialog is open.
					context.keymap.layer(() => ({
						mode: "global",
						commands: [
							{
								id: "floow-predictions-ai.predict",
								title: "Predict my next message",
								description: "Run a prediction now if none is being generated",
								slash: { name: "predict" },
								palette: true,
								bind: false,
								enabled: () => !disposed,
								run: () => predictNow(),
							},
						],
					}))
					return null
				},
			}),
		)

		return () => {
			disposed = true
			context.renderer.off("frame", onFrame)
			for (const off of offs) off()
			try {
				if (painted) painter.restore(painted)
			} catch {}
			painted = undefined
		}
	},
})
