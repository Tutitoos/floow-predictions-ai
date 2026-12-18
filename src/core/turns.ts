import type { Suggestion } from "./types"

export class TurnGate {
	private next = 0
	private readonly live = new Map<
		string,
		{ token: number; ctl: AbortController }
	>()

	get size(): number {
		return this.live.size
	}

	start(sessionID: string): { token: number; signal: AbortSignal } {
		this.live
			.get(sessionID)
			?.ctl.abort(new DOMException("superseded", "AbortError"))
		const ctl = new AbortController()
		const token = ++this.next
		this.live.set(sessionID, { token, ctl })
		return { token, signal: ctl.signal }
	}

	cancel(sessionID: string): void {
		this.live
			.get(sessionID)
			?.ctl.abort(new DOMException("cancelled", "AbortError"))
		this.live.delete(sessionID)
	}

	isCurrent(sessionID: string, token: number): boolean {
		return this.live.get(sessionID)?.token === token
	}

	cancelAll(): void {
		for (const e of this.live.values())
			e.ctl.abort(new DOMException("cancelled", "AbortError"))
		this.live.clear()
	}
}

const INFLIGHT = Symbol.for("floow-predictions-ai.inflight")

// Lives on globalThis so separate module copies in one process share it.
function inflight(): Set<string> {
	const g = globalThis as Record<symbol, unknown>
	const cur = g[INFLIGHT]
	if (cur instanceof Set) return cur
	const created = new Set<string>()
	g[INFLIGHT] = created
	return created
}

export function claimGlobal(key: string): boolean {
	const s = inflight()
	if (s.has(key)) return false
	s.add(key)
	return true
}

export function releaseGlobal(key: string): void {
	inflight().delete(key)
}

export class SuggestionStore {
	private readonly map = new Map<string, Suggestion>()

	constructor(private readonly max = 200) {}

	get size(): number {
		return this.map.size
	}

	set(s: Suggestion): void {
		this.map.delete(s.sessionID)
		this.map.set(s.sessionID, s)
		if (this.map.size > this.max) {
			const oldest = this.map.keys().next()
			if (!oldest.done) this.map.delete(oldest.value)
		}
	}

	get(sessionID: string): Suggestion | undefined {
		const s = this.map.get(sessionID)
		if (s) {
			this.map.delete(sessionID)
			this.map.set(sessionID, s)
		}
		return s
	}

	delete(sessionID: string): void {
		this.map.delete(sessionID)
	}
}
