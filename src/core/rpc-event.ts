import type { Suggestion } from "./types"

export type ClientEvent =
	| { kind: "suggestion"; serverID: string; suggestion: Suggestion }
	| { kind: "cleared"; serverID: string; sessionID: string }

const PREFIX = "rpc.floow-predictions-ai."
const MAX_TEXT = 500
const MAX_ID = 128

// Any plugin on the bus can emit `rpc.floow-predictions-ai.*`: every field is checked.
const id = (v: unknown): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= MAX_ID
const turn = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v > 0
const text = (v: unknown): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= MAX_TEXT

function suggestion(raw: unknown): Suggestion | undefined {
	if (typeof raw !== "object" || raw === null) return undefined
	if (!("sessionID" in raw) || !("turn" in raw) || !("text" in raw))
		return undefined
	const { sessionID, turn: t, text: x } = raw
	return id(sessionID) && turn(t) && text(x)
		? { sessionID, turn: t, text: x }
		: undefined
}

export function parseRpcEvent(
	raw: unknown,
	serverID: string,
): ClientEvent | undefined {
	if (!id(serverID) || typeof raw !== "object" || raw === null) return undefined
	if (!("type" in raw) || typeof raw.type !== "string") return undefined
	if (!raw.type.startsWith(PREFIX)) return undefined
	const body =
		"data" in raw ? raw.data : "payload" in raw ? raw.payload : undefined
	const name = raw.type.slice(PREFIX.length)
	if (name === "suggestion") {
		const s = suggestion(body)
		return s ? { kind: "suggestion", serverID, suggestion: s } : undefined
	}
	if (name === "cleared") {
		if (typeof body !== "object" || body === null || !("sessionID" in body))
			return undefined
		return id(body.sessionID)
			? { kind: "cleared", serverID, sessionID: body.sessionID }
			: undefined
	}
	return undefined
}

/**
 * The desktop app wraps an RPC reply as `{output: <reply>}`; the TUI client returns the reply itself.
 */
export function rpcOutput(json: unknown): unknown {
	return typeof json === "object" && json !== null && "output" in json
		? json.output
		: undefined
}

// The `latest` RPC reply; `{text:"",turn:0}` means no suggestion.
export function parseLatest(
	raw: unknown,
	sessionID: string,
): Suggestion | undefined {
	if (typeof raw !== "object" || raw === null) return undefined
	if (!("text" in raw) || !("turn" in raw)) return undefined
	const { text: x, turn: t } = raw
	return turn(t) && text(x) ? { sessionID, turn: t, text: x } : undefined
}
