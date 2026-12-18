import type { Suggestion } from "./types"

export interface GhostState {
	suggestion?: Suggestion | undefined
	activeSessionID?: string | undefined
	composerText: string
	composerActive: boolean
}

export function decideGhost(s: GhostState): string | undefined {
	const sug = s.suggestion
	if (!sug || sug.sessionID !== s.activeSessionID) return undefined
	if (!s.composerActive || s.composerText.trim() !== "") return undefined
	return sug.text
}
