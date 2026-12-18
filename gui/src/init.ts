import plugin from "@opencode/plugin"
import { createGhostController } from "../../src/core/controller"
import { parseLatest, parseRpcEvent } from "../../src/core/rpc-event"

const RPC_ID = "floow-predictions-ai"

// Thin adapter: every decision lives in the controller.
module.exports = plugin.defineWindow((ctx) => {
	const { Server, Composer, Sessions } = ctx.services

	const controller = createGhostController({
		text: () => Composer.Text(),
		active: () =>
			Composer.Active() && Composer.Focused() && !Composer.Composing(),
		setGhost: (text) => Composer.SetGhostText(text),
		clearGhost: () => Composer.ClearGhostText(),
		insert: (text) => Composer.InsertText(text),
		routed() {
			const s = Sessions.Routed()
			return s ? { serverID: s.serverId, sessionID: s.id } : undefined
		},
		async fetchLatest(serverID, sessionID) {
			const res = await Server.RpcAsync(
				RPC_ID,
				"latest",
				{ sessionID },
				{ server: serverID },
			)
			return res.ok ? parseLatest(res.json, sessionID) : undefined
		},
	})

	// Async entry points reject only when host getters throw: fail closed.
	const quiet = (p: Promise<void>) => {
		p.catch(() => {})
	}

	Server.OnEvent(`rpc.${RPC_ID}.`, { server: "*" }).Connect((e) => {
		const ev = parseRpcEvent(e, e.serverId)
		if (ev) controller.onEvent(ev)
	})
	Composer.TextChanged.Connect(() => controller.onTextChanged())
	Composer.FocusChanged.Connect(() => controller.onFocusChanged())
	Sessions.RoutedChanged.Connect(() => quiet(controller.onRouteChanged()))
	// A reconnect may follow a server restart: drop stale ghosts and ask again.
	Server.Connected.Connect((up) => {
		if (up) quiet(controller.onReconnected())
	})

	// Disabled commands turn their keybind off, so Tab reaches the composer normally.
	ctx.AddCommand({
		id: "accept",
		title: "Accept prompt suggestion",
		bind: "tab",
		editable: true,
		hidden: true,
		enabled: () => controller.canAccept(),
		run: () => (controller.accept() ? undefined : false),
	})

	quiet(controller.onRouteChanged())
})
