import type { ModelRef, Options } from "./types"

const MAX_MODELS = 5

const freezeModel = (m: ModelRef): ModelRef => Object.freeze({ ...m })

export function parseModel(s: string): ModelRef | undefined {
	const i = s.indexOf("/")
	if (i <= 0 || i === s.length - 1) return undefined
	return { providerID: s.slice(0, i), id: s.slice(i + 1) }
}

export const DEFAULTS: Readonly<Options> = Object.freeze({
	enabled: true,
	models: Object.freeze([
		freezeModel({ providerID: "google", id: "gemini-3.5-flash-lite" }),
		freezeModel({ providerID: "claude-agent", id: "haiku" }),
	]) as ModelRef[],
	contextTurns: 3,
	maxContextChars: 4000,
	maxSuggestionChars: 200,
	timeoutMs: 8000,
	debug: false,
})

const RANGES = {
	contextTurns: [1, 10],
	maxContextChars: [500, 20000],
	maxSuggestionChars: [20, 500],
	timeoutMs: [1000, 30000],
} as const

type NumKey = keyof typeof RANGES

const copyModels = (models: readonly ModelRef[]): ModelRef[] =>
	models.map((m) => ({ ...m }))

export function parseOptions(raw: unknown): {
	options: Options
	warnings: string[]
} {
	const warnings: string[] = []
	const options: Options = { ...DEFAULTS, models: copyModels(DEFAULTS.models) }
	if (raw === undefined) return { options, warnings }
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		warnings.push("options must be an object; using defaults")
		return { options, warnings }
	}
	const has = (k: string) => Object.hasOwn(raw, k)
	const get = (k: string): unknown => (raw as Record<string, unknown>)[k]

	for (const k of Object.keys(raw)) {
		if (
			k !== "enabled" &&
			k !== "debug" &&
			k !== "models" &&
			!Object.hasOwn(RANGES, k)
		)
			warnings.push(`unknown option "${k}" ignored`)
	}

	for (const k of ["enabled", "debug"] as const) {
		if (!has(k)) continue
		const v = get(k)
		if (typeof v === "boolean") options[k] = v
		else warnings.push(`${k} must be a boolean; using default`)
	}

	for (const k of Object.keys(RANGES) as NumKey[]) {
		if (!has(k)) continue
		const v = get(k)
		if (typeof v !== "number" || !Number.isInteger(v)) {
			warnings.push(`${k} must be an integer; using default`)
			continue
		}
		const [lo, hi] = RANGES[k]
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
