import type { Turn } from "../core/types"
import type { HostEvent } from "./predictor"

// SDK payloads are external data: every field is checked, malformed input is skipped, never thrown on.
const field = (o: unknown, k: string): unknown =>
	typeof o === "object" && o !== null ? Reflect.get(o, k) : undefined

export function toHostEvent(raw: unknown): HostEvent | undefined {
	const type = field(raw, "type")
	const sessionID = field(field(raw, "data"), "sessionID")
	if (typeof type !== "string" || typeof sessionID !== "string")
		return undefined
	const out: HostEvent = { type, sessionID }
	const directory = field(field(raw, "location"), "directory")
	if (typeof directory === "string") out.directory = directory
	return out
}

export function toDirectory(session: unknown): string | undefined {
	const d = field(field(session, "location"), "directory")
	return typeof d === "string" ? d : undefined
}

/** Stored cooldowns are external data too: keep finite numbers only. */
export function toCooldowns(raw: unknown): Record<string, number> {
	const out: Record<string, number> = {}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out
	for (const [k, v] of Object.entries(raw))
		if (typeof v === "number" && Number.isFinite(v)) out[k] = v
	return out
}

/** Keeps user/assistant TEXT only: no tool, reasoning or other message kinds. */
export function toTurns(messages: unknown): Turn[] {
	const turns: Turn[] = []
	if (!Array.isArray(messages)) return turns
	for (const m of messages) {
		const type = field(m, "type")
		if (type === "user") {
			const text = field(m, "text")
			if (typeof text === "string") turns.push({ role: "user", text })
		} else if (type === "assistant") {
			const content = field(m, "content")
			if (!Array.isArray(content)) continue
			let text = ""
			for (const c of content) {
				const t = field(c, "text")
				if (field(c, "type") === "text" && typeof t === "string") text += t
			}
			turns.push({ role: "assistant", text })
		}
	}
	return turns
}
