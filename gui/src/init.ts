import plugin from "@opencode/plugin"
import { createGhostController } from "../../src/core/controller"
import {
	type PredictStatus,
	parsePredictStatus,
	predictNotice,
} from "../../src/core/predict"
import { parseLatest, parseRpcEvent, rpcOutput } from "../../src/core/rpc-event"

const RPC_ID = "floow-predictions-ai"

// Thin adapter: every decision lives in the controller.
module.exports = plugin.defineWindow((ctx) => {
	const { Server, Composer, Sessions, Toast } = ctx.services

	// The plugin instance is per directory: without it the server looks in its own.
	const directoryOf = (s: { directory: string } | null) =>
		s ? { directory: s.directory } : {}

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
				{ server: serverID, ...directoryOf(Sessions.Routed()) },
			)
			return res.ok ? parseLatest(rpcOutput(res.json), sessionID) : undefined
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

	// `/predict`: ask the server now. The ghost arrives through the usual suggestion event; only a
	// miss needs a notice. Never rejects.
	async function predictNow(): Promise<void> {
		const s = Sessions.Routed()
		if (!s) return
		let status: PredictStatus | undefined
		try {
			const res = await Server.RpcAsync(
				RPC_ID,
				"predict",
				{ sessionID: s.id },
				{ server: s.serverId, directory: s.directory, timeout: 15 },
			)
			status = res.ok ? parsePredictStatus(rpcOutput(res.json)) : undefined
		} catch {
			status = undefined
		}
		const notice = predictNotice(status)
		if (!notice) return
		try {
			if (notice.variant === "error") Toast.Error(notice.message)
			else Toast.Info(notice.message)
		} catch {}
	}

	ctx.AddCommand({
		id: "predict",
		title: "Predict my next message",
		description: "Run a prediction now if none is being generated",
		slash: { name: "predict" },
		requiresSession: true,
		run: () => predictNow(),
	})

	quiet(controller.onRouteChanged())
})
