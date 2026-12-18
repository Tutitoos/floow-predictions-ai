import type { ModelRef, Options } from "./types"

const MAX_MODELS = 5
const MAX_PART = 200
const MAX_KEY = 40

const freezeModel = (m: ModelRef): ModelRef => Object.freeze({ ...m })

export function parseModel(s: string): ModelRef | undefined {
	const i = s.indexOf("/")
	if (i < 0) return undefined
	const providerID = s.slice(0, i).trim()
	const id = s.slice(i + 1).trim()
	if (
		!providerID ||
		!id ||
		providerID.length > MAX_PART ||
		id.length > MAX_PART
	)
		return undefined
	return { providerID, id }
}

const defaultModels: ModelRef[] = [
	freezeModel({ providerID: "google", id: "gemini-2.5-flash-lite" }),
	freezeModel({ providerID: "google", id: "gemini-3-flash-preview" }),
	freezeModel({ providerID: "openai", id: "gpt-6.1-terra-fast" }),
	freezeModel({ providerID: "claude-agent", id: "haiku" }),
]
Object.freeze(defaultModels)

export const DEFAULTS: Readonly<Options> = Object.freeze({
	enabled: true,
	models: defaultModels,
	contextTurns: 2,
	maxContextChars: 2000,
	maxSuggestionChars: 200,
	timeoutMs: 5000,
	debug: false,
})

const NUMERIC = [
	["contextTurns", 1, 10],
	["maxContextChars", 500, 20000],
	["maxSuggestionChars", 20, 500],
	["timeoutMs", 1000, DEFAULTS.timeoutMs],
] as const

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v)

export function parseOptions(raw: unknown): {
	options: Options
	warnings: string[]
} {
	const warnings: string[] = []
	const options: Options = {
		...DEFAULTS,
		models: DEFAULTS.models.map((m) => ({ ...m })),
	}
	if (raw === undefined) return { options, warnings }
	if (!isRecord(raw)) {
		warnings.push("options must be an object; using defaults")
		return { options, warnings }
	}
	const has = (k: string) => Object.hasOwn(raw, k)
	const get = (k: string): unknown => raw[k]

	for (const k of Object.keys(raw)) {
		if (
			k !== "enabled" &&
			k !== "debug" &&
			k !== "models" &&
			!NUMERIC.some((n) => n[0] === k)
		)
			warnings.push(
				`unknown option ${JSON.stringify(k.length > MAX_KEY ? `${k.slice(0, MAX_KEY)}…` : k)} ignored`,
			)
	}

	for (const k of ["enabled", "debug"] as const) {
		if (!has(k)) continue
		const v = get(k)
		if (typeof v === "boolean") options[k] = v
		else warnings.push(`${k} must be a boolean; using default`)
	}

	for (const [k, lo, hi] of NUMERIC) {
		if (!has(k)) continue
		const v = get(k)
		if (typeof v !== "number" || !Number.isInteger(v)) {
			warnings.push(`${k} must be an integer; using default`)
			continue
		}
		options[k] = Math.min(hi, Math.max(lo, v))
	}

	if (has("models")) {
		const v = get("models")
		const parsed: ModelRef[] = []
		if (Array.isArray(v) && v.length > 0) {
			for (const s of v.slice(0, MAX_MODELS)) {
				const m = typeof s === "string" ? parseModel(s) : undefined
				if (!m) break
				parsed.push(m)
			}
		}
		if (
			!Array.isArray(v) ||
			parsed.length !== Math.min(v.length, MAX_MODELS) ||
			parsed.length === 0
		)
			warnings.push(
				'models must be a non-empty array of "provider/model" strings; using defaults',
			)
		else {
			options.models = parsed
			if (v.length > MAX_MODELS) warnings.push(`models capped at ${MAX_MODELS}`)
		}
	}
	return { options, warnings }
}
