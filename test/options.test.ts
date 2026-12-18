import { expect, test } from "bun:test"
import { DEFAULTS, parseModel, parseOptions } from "../src/core/options"

test("undefined yields defaults without warnings", () => {
	const r = parseOptions(undefined)
	expect(r.options).toEqual(DEFAULTS)
	expect(r.warnings).toEqual([])
})

test("parseModel splits on the first slash", () => {
	expect(parseModel("google/gemini-3.5-flash-lite")).toEqual({
		providerID: "google",
		id: "gemini-3.5-flash-lite",
	})
	expect(parseModel("a/b/c")).toEqual({ providerID: "a", id: "b/c" })
	for (const s of ["", "nomodel", "/x", "x/"])
		expect(parseModel(s)).toBeUndefined()
})

test("parseModel trims and bounds parts", () => {
	for (const s of [
		" /x",
		"a/ ",
		`${"a".repeat(201)}/b`,
		`a/${"b".repeat(201)}`,
	])
		expect(parseModel(s)).toBeUndefined()
	expect(parseModel(" a / b ")).toEqual({ providerID: "a", id: "b" })
	expect(parseModel("a / b")).toEqual({ providerID: "a", id: "b" })
	const p = "a".repeat(200)
	expect(parseModel(`${p}/${p}`)).toEqual({ providerID: p, id: p })
})

test("defaults match the documented values", () => {
	expect(parseOptions(undefined).options).toEqual({
		enabled: true,
		models: [
			{ providerID: "google", id: "gemini-3.5-flash-lite" },
			{ providerID: "claude-agent", id: "haiku" },
		],
		contextTurns: 3,
		maxContextChars: 4000,
		maxSuggestionChars: 200,
		timeoutMs: 8000,
		debug: false,
	})
})

test("numeric range boundaries", () => {
	const cases = [
		["timeoutMs", 1000, 30000],
		["contextTurns", 1, 10],
		["maxContextChars", 500, 20000],
		["maxSuggestionChars", 20, 500],
	] as const
	for (const [k, lo, hi] of cases) {
		expect(parseOptions({ [k]: lo }).options[k]).toBe(lo)
		expect(parseOptions({ [k]: lo - 1 }).options[k]).toBe(lo)
		expect(parseOptions({ [k]: hi }).options[k]).toBe(hi)
		expect(parseOptions({ [k]: hi + 1 }).options[k]).toBe(hi)
	}
})

test("unknown-key warnings are bounded and escape control characters", () => {
	const long =
		parseOptions({ [`k${"x".repeat(1_000_000)}`]: 1 }).warnings[0] ?? ""
	expect(long.length).toBeLessThanOrEqual(80)
	const nl = parseOptions({ "a\nb": 1 }).warnings[0] ?? ""
	expect(nl).not.toContain("\n")
})

test("invalid models fall back to defaults with one warning", () => {
	for (const models of [["bad"], [], "x", [1], ["a/b", "bad"]]) {
		const r = parseOptions({ models })
		expect(r.options.models).toEqual(DEFAULTS.models)
		expect(r.warnings).toHaveLength(1)
	}
})

test("valid models are parsed and capped at 5", () => {
	const r = parseOptions({ models: ["a/1", "a/2", "a/3", "a/4", "a/5", "a/6"] })
	expect(r.options.models).toHaveLength(5)
	expect(r.warnings).toHaveLength(1)
	expect(parseOptions({ models: ["p/m"] }).options.models).toEqual([
		{ providerID: "p", id: "m" },
	])
})

test("out-of-range integers clamp", () => {
	expect(parseOptions({ timeoutMs: 50 }).options.timeoutMs).toBe(1000)
	expect(parseOptions({ timeoutMs: 999999 }).options.timeoutMs).toBe(30000)
	expect(parseOptions({ contextTurns: 0 }).options.contextTurns).toBe(1)
	expect(parseOptions({ contextTurns: 99 }).options.contextTurns).toBe(10)
	expect(parseOptions({ maxContextChars: 1 }).options.maxContextChars).toBe(500)
	expect(parseOptions({ maxContextChars: 1e6 }).options.maxContextChars).toBe(
		20000,
	)
	expect(
		parseOptions({ maxSuggestionChars: 1 }).options.maxSuggestionChars,
	).toBe(20)
	expect(
		parseOptions({ maxSuggestionChars: 9999 }).options.maxSuggestionChars,
	).toBe(500)
})

test("non-integer numbers fall back to default with a warning", () => {
	for (const v of [1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null]) {
		const r = parseOptions({ contextTurns: v })
		expect(r.options.contextTurns).toBe(DEFAULTS.contextTurns)
		expect(r.warnings).toHaveLength(1)
	}
})

test("enabled and debug accept booleans only", () => {
	expect(parseOptions({ enabled: false, debug: true }).options).toMatchObject({
		enabled: false,
		debug: true,
	})
	const r = parseOptions({ enabled: "no", debug: 1 })
	expect(r.options.enabled).toBe(true)
	expect(r.options.debug).toBe(false)
	expect(r.warnings).toHaveLength(2)
})

test("unknown keys warn and are ignored, including __proto__", () => {
	const r = parseOptions(JSON.parse('{"foo":1,"__proto__":{"enabled":false}}'))
	expect(r.options).toEqual(DEFAULTS)
	expect(r.warnings).toHaveLength(2)
	expect(Object.getPrototypeOf(r.options)).toBe(Object.prototype)
})

test("non-object input yields defaults with a warning", () => {
	for (const raw of [null, [], "x", 3, true]) {
		const r = parseOptions(raw)
		expect(r.options).toEqual(DEFAULTS)
		expect(r.warnings).toHaveLength(1)
	}
})

test("results are fresh and defaults are frozen", () => {
	const a = parseOptions(undefined).options
	a.models.push({ providerID: "x", id: "y" })
	const first = a.models[0]
	if (first) first.id = "mutated"
	a.timeoutMs = 1
	const b = parseOptions(undefined).options
	expect(b).toEqual(DEFAULTS)
	expect(b.models).toHaveLength(2)
	expect(Object.isFrozen(DEFAULTS)).toBe(true)
	expect(Object.isFrozen(DEFAULTS.models)).toBe(true)
	expect(Object.isFrozen(DEFAULTS.models[0])).toBe(true)
})
