import { expect, test } from "bun:test"
import { parseLatest, parseRpcEvent, rpcOutput } from "../src/core/rpc-event"

const P = "rpc.floow-predictions-ai."
const good = { sessionID: "s1", turn: 2, text: "run the tests" }

test("rpcOutput unwraps the desktop reply envelope and nothing else", () => {
	expect(rpcOutput({ output: { status: "busy" } })).toEqual({ status: "busy" })
	for (const bad of [undefined, null, "x", 3, { status: "busy" }])
		expect(rpcOutput(bad)).toBeUndefined()
})

test("accepts a suggestion under data", () =>
	expect(
		parseRpcEvent({ type: `${P}suggestion`, data: good }, "local"),
	).toEqual({ kind: "suggestion", serverID: "local", suggestion: good }))
test("accepts a suggestion under payload", () =>
	expect(
		parseRpcEvent({ type: `${P}suggestion`, payload: good }, "srv"),
	).toEqual({ kind: "suggestion", serverID: "srv", suggestion: good }))
test("accepts cleared", () =>
	expect(
		parseRpcEvent({ type: `${P}cleared`, data: { sessionID: "s1" } }, "local"),
	).toEqual({ kind: "cleared", serverID: "local", sessionID: "s1" }))
test("accepts any sessionID charset", () =>
	expect(
		parseRpcEvent({ type: `${P}cleared`, data: { sessionID: "a b/ü" } }, "l"),
	).toEqual({ kind: "cleared", serverID: "l", sessionID: "a b/ü" }))

test("rejects wrong prefix", () =>
	expect(
		parseRpcEvent({ type: "rpc.other.suggestion", data: good }, "l"),
	).toBeUndefined())
test("rejects unknown event name", () =>
	expect(parseRpcEvent({ type: `${P}other`, data: good }, "l")).toBeUndefined())
test("rejects non-objects", () => {
	for (const v of [undefined, null, 1, "x", []])
		expect(parseRpcEvent(v, "l")).toBeUndefined()
})
test("rejects missing fields", () => {
	for (const k of ["sessionID", "turn", "text"] as const) {
		const { [k]: _, ...rest } = good
		expect(
			parseRpcEvent({ type: `${P}suggestion`, data: rest }, "l"),
		).toBeUndefined()
	}
})
test("rejects wrong types", () => {
	for (const bad of [
		{ ...good, text: 5 },
		{ ...good, sessionID: 5 },
		{ ...good, turn: "2" },
	])
		expect(
			parseRpcEvent({ type: `${P}suggestion`, data: bad }, "l"),
		).toBeUndefined()
})
test("rejects turn that is not a positive integer", () => {
	for (const turn of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
		expect(
			parseRpcEvent({ type: `${P}suggestion`, data: { ...good, turn } }, "l"),
		).toBeUndefined()
})
test("rejects empty or oversized text", () => {
	for (const text of ["", "x".repeat(501)])
		expect(
			parseRpcEvent({ type: `${P}suggestion`, data: { ...good, text } }, "l"),
		).toBeUndefined()
})
test("accepts text of exactly 500 chars", () =>
	expect(
		parseRpcEvent(
			{ type: `${P}suggestion`, data: { ...good, text: "x".repeat(500) } },
			"l",
		),
	).toBeDefined())
test("rejects empty or oversized sessionID", () => {
	for (const sessionID of ["", "s".repeat(129)])
		expect(
			parseRpcEvent({ type: `${P}cleared`, data: { sessionID } }, "l"),
		).toBeUndefined()
})
test("rejects an empty server id", () =>
	expect(
		parseRpcEvent({ type: `${P}suggestion`, data: good }, ""),
	).toBeUndefined())

test("latest: valid reply for the asked session", () =>
	expect(parseLatest({ text: "hi", turn: 3 }, "s1")).toEqual({
		sessionID: "s1",
		turn: 3,
		text: "hi",
	}))
test("latest: empty text with turn 0 means no suggestion", () =>
	expect(parseLatest({ text: "", turn: 0 }, "s1")).toBeUndefined())
test("latest: malformed replies are ignored", () => {
	for (const v of [
		undefined,
		null,
		"x",
		{ text: "hi" },
		{ text: "hi", turn: 0 },
		{ text: 1, turn: 1 },
		{ text: "x".repeat(501), turn: 1 },
		{ text: "hi", turn: 1.5 },
	])
		expect(parseLatest(v, "s1")).toBeUndefined()
})

test("rejects a type that only starts like the event name", () => {
	for (const type of [
		`${P}suggestionX`,
		"rpc.floow-predictions-aiX.suggestion",
	])
		expect(parseRpcEvent({ type, data: good }, "l")).toBeUndefined()
})
test("ignores extra and __proto__ fields", () => {
	const data = JSON.parse(
		'{"sessionID":"s1","turn":2,"text":"hi","__proto__":{"x":1},"extra":1}',
	)
	const e = parseRpcEvent({ type: `${P}suggestion`, data }, "l")
	expect(e).toEqual({
		kind: "suggestion",
		serverID: "l",
		suggestion: { sessionID: "s1", turn: 2, text: "hi" },
	})
})
test("data takes precedence over payload", () =>
	expect(
		parseRpcEvent(
			{
				type: `${P}suggestion`,
				data: good,
				payload: { ...good, text: "other" },
			},
			"l",
		),
	).toEqual({ kind: "suggestion", serverID: "l", suggestion: good }))
