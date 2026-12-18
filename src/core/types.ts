export type Role = "user" | "assistant"
export interface Turn {
	role: Role
	text: string
}
export interface ModelRef {
	providerID: string
	id: string
}
export interface Suggestion {
	sessionID: string
	turn: number
	text: string
}
export interface Options {
	enabled: boolean
	models: ModelRef[]
	contextTurns: number
	maxContextChars: number
	maxSuggestionChars: number
	timeoutMs: number
	debug: boolean
}
