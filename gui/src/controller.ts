import { decideGhost } from "../../src/core/ghost"
import type { ClientEvent } from "../../src/core/rpc-event"
import type { Suggestion } from "../../src/core/types"

export interface GhostIO {
	text(): string
	active(): boolean
	setGhost(text: string): void
	clearGhost(): void
	insert(text: string): void
	routed(): { serverID: string; sessionID: string } | undefined
	fetchLatest(
		serverID: string,
		sessionID: string,
	): Promise<Suggestion | undefined>
}

// Holds the suggestion of the routed session only. Every input is re-evaluated through
// `decideGhost`; the host's own ghost is cleared whenever the answer is "no".
export function createGhostController(io: GhostIO) {
	let current: { serverID: string; suggestion: Suggestion } | undefined
	let floor = 0 // highest turn seen for the routed session; older ones are stale
	let shown: string | undefined // what is painted now
	let token = 0 // invalidates in-flight `latest` fetches

	function wanted(): string | undefined {
		const r = io.routed()
		if (!current || !r || current.serverID !== r.serverID) return undefined
		return decideGhost({
			suggestion: current.suggestion,
			activeSessionID: r.sessionID,
			composerText: io.text(),
			composerActive: io.active(),
		})
	}

	function clear() {
		if (shown === undefined) return
		shown = undefined
		io.clearGhost()
	}

	function refresh() {
		const t = wanted()
		if (t === undefined) return clear()
		if (t === shown) return
		shown = t
		io.setGhost(t)
	}

	function apply(serverID: string, s: Suggestion) {
		const r = io.routed()
		if (!r || r.serverID !== serverID || r.sessionID !== s.sessionID) return
		if (s.turn < floor) return
		floor = s.turn
		current = { serverID, suggestion: s }
		refresh()
	}

	return {
		onEvent(e: ClientEvent) {
			if (e.kind === "suggestion") return apply(e.serverID, e.suggestion)
			const r = io.routed()
			if (!r || r.serverID !== e.serverID || r.sessionID !== e.sessionID) return
			current = undefined
			refresh()
		},
		// The host drops its ghost on any edit; repaint only if it is still wanted.
		onTextChanged() {
			token++
			if (wanted() === undefined) clear()
			else {
				shown = undefined
				refresh()
			}
		},
		// Also the entry point for a reconnect: stale ghosts never survive it.
		async onRouteChanged() {
			const my = ++token
			current = undefined
			floor = 0
			clear()
			const r = io.routed()
			if (!r) return
			let s: Suggestion | undefined
			try {
				s = await io.fetchLatest(r.serverID, r.sessionID)
			} catch {
				return
			}
			if (my === token && s) apply(r.serverID, s)
		},
		canAccept: () => shown !== undefined && wanted() === shown,
		accept() {
			const t = wanted()
			if (t === undefined || t !== shown) return false
			token++
			current = undefined
			clear()
			io.insert(t)
			return true
		},
	}
}
