import { decideGhost } from "./ghost"
import type { ClientEvent } from "./rpc-event"
import type { Suggestion } from "./types"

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

// Shared by the desktop and TUI clients. Holds the suggestion of the routed session only. Every input is re-evaluated through
// `decideGhost`; the host's own ghost is cleared whenever the answer is "no".
export function createGhostController(io: GhostIO) {
	let current: { serverID: string; suggestion: Suggestion } | undefined
	let floor = 0 // highest turn seen for the routed session; older ones are stale
	let shown: string | undefined // what is painted now
	let token = 0 // invalidates in-flight `latest` fetches
	// Highest turn accepted or cleared per session: the server keeps the entry until the
	// next turn, so a refetch must not show it again. Bounded; cleared on reconnect.
	const consumed = new Map<string, number>()
	const keyOf = (serverID: string, sessionID: string) =>
		`${serverID}\0${sessionID}`

	function consume(serverID: string, sessionID: string, turn: number) {
		const k = keyOf(serverID, sessionID)
		const prev = consumed.get(k) ?? 0
		consumed.delete(k)
		consumed.set(k, Math.max(prev, turn))
		if (consumed.size > 64) {
			const oldest = consumed.keys().next()
			if (!oldest.done) consumed.delete(oldest.value)
		}
	}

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
		if (
			s.turn < floor ||
			s.turn <= (consumed.get(keyOf(serverID, s.sessionID)) ?? 0)
		)
			return
		floor = s.turn
		current = { serverID, suggestion: s }
		refresh()
	}

	async function routeChanged() {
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
	}

	return {
		onEvent(e: ClientEvent) {
			if (e.kind === "suggestion") return apply(e.serverID, e.suggestion)
			const r = io.routed()
			if (!r || r.serverID !== e.serverID || r.sessionID !== e.sessionID) return
			// A fetch started before this event may carry the entry that was just cleared.
			token++
			consume(
				e.serverID,
				e.sessionID,
				Math.max(floor, current?.suggestion.turn ?? 0),
			)
			current = undefined
			refresh()
		},
		// Focus/blur re-evaluates only: it must not invalidate an in-flight fetch.
		onFocusChanged: refresh,
		// A reconnect may follow a server restart, which resets turn counters.
		onReconnected() {
			consumed.clear()
			return routeChanged()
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
		onRouteChanged: routeChanged,
		// Fail-closed exit for a client that can no longer trust its editor: forget the suggestion
		// and its turn so neither Tab nor a refetch can bring it back.
		drop() {
			token++
			if (current)
				consume(
					current.serverID,
					current.suggestion.sessionID,
					current.suggestion.turn,
				)
			current = undefined
			clear()
		},
		hasSuggestion: () => current !== undefined,
		canAccept: () => shown !== undefined && wanted() === shown,
		accept() {
			const t = wanted()
			if (t === undefined || t !== shown) return false
			token++
			if (current)
				consume(
					current.serverID,
					current.suggestion.sessionID,
					current.suggestion.turn,
				)
			current = undefined
			clear()
			io.insert(t)
			return true
		},
	}
}
