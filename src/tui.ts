import { Plugin } from "@opencode/plugin/tui"
import { createGhostController } from "./core/controller"
import { parseLatest, parseRpcEvent } from "./core/rpc-event"
import { Predictions } from "./rpc"
import { createPlaceholderPainter, type EditorLike } from "./tui/placeholder"

// Single server: the controller only needs a constant to route events and fetches.
const SERVER = "tui"

// opencode bundles its own @opentui/core, so `instanceof` never matches: recognise the prompt's
// multi-line textarea by shape. The single-line input (dialogs) has `maxLength`.
function isPromptEditor(
	x: unknown,
): x is EditorLike & { isDestroyed: boolean } {
	if (typeof x !== "object" || x === null) return false
	if (!("plainText" in x) || typeof x.plainText !== "string") return false
	if (!("insertText" in x) || typeof x.insertText !== "function") return false
	if (!("placeholder" in x)) return false
	if ("maxLength" in x) return false
	return !("isDestroyed" in x && x.isDestroyed === true)
}

export default Plugin.define({
	id: "floow-predictions-ai.tui",
	setup(context) {
		const rpc = context.client.rpc(Predictions)
		const painter = createPlaceholderPainter("Tab")
		let ghost: string | undefined
		let painted: EditorLike | undefined // editor holding our placeholder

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

		function paint() {
			const ed = focused()
			if (painted && painted !== ed) painter.restore(painted)
			painted = ed
			if (ed) painter.paint(ed, ghost)
		}

		const controller = createGhostController({
			text: () => focused()?.plainText ?? "",
			active() {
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
				paint()
			},
			clearGhost() {
				ghost = undefined
				paint()
			},
			insert: (text) => focused()?.insertText(text),
			routed() {
				const id = sessionID()
				return id === undefined
					? undefined
					: { serverID: SERVER, sessionID: id }
			},
			async fetchLatest(_serverID, id) {
				return parseLatest(await rpc.latest({ sessionID: id }), id)
			},
		})

		const offs: (() => void)[] = []
		const onEvent = (e: unknown) => {
			const ev = parseRpcEvent(e, SERVER)
			if (ev) controller.onEvent(ev)
		}
		offs.push(
			rpc.events.on("suggestion", onEvent),
			rpc.events.on("cleared", onEvent),
			// A reconnect may follow a server restart: drop stale ghosts and ask again.
			context.data.on("server.connected", () => controller.onReconnected()),
		)
		// The prompt may now be covered by a dialog textarea (or uncovered again).
		for (const type of [
			"permission.asked",
			"permission.replied",
			"form.created",
			"form.replied",
			"form.cancelled",
		] as const)
			offs.push(context.data.on(type, () => controller.onFocusChanged()))

		// The host rewrites the placeholder from its own reactive state, and the router and the
		// editor have no change events for plugins: reconcile on frames. Each step is a compare.
		let lastSession: string | undefined
		let lastEditor: EditorLike | undefined
		let lastText = ""
		const onFrame = () => {
			const id = sessionID()
			if (id !== lastSession) {
				lastSession = id
				controller.onRouteChanged()
			}
			const ed = focused()
			if (ed !== lastEditor) {
				lastEditor = ed
				controller.onFocusChanged()
			}
			if (ed && controller.hasSuggestion() && ed.plainText !== lastText) {
				lastText = ed.plainText
				controller.onTextChanged()
			}
			if (ed && ghost !== undefined) painter.paint(ed, ghost)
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
								enabled: () => controller.canAccept(),
								run: () => (controller.accept() ? undefined : false),
							},
						],
					}))
					return null
				},
			}),
		)

		return () => {
			context.renderer.off("frame", onFrame)
			for (const off of offs) off()
			if (painted) painter.restore(painted)
		}
	},
})
