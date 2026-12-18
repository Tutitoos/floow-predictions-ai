import { expect, test } from "bun:test"
import {
	toCooldowns,
	toDirectory,
	toHostEvent,
	toTurns,
} from "../src/server/mapping"

test("toCooldowns keeps finite numbers and survives any stored shape", () => {
	expect(
		toCooldowns({ "p/a": 5, "p/b": "x", "p/c": null, "p/d": Number.NaN }),
	).toEqual({ "p/a": 5 })
	for (const bad of [undefined, null, "s", 3, [1, 2]])
		expect(toCooldowns(bad)).toEqual({})
})

test("toHostEvent maps a well-formed event", () => {
	expect(
		toHostEvent({
			type: "session.deleted",
			data: { sessionID: "s1" },
			location: { directory: "/a" },
		}),
	).toEqual({ type: "session.deleted", sessionID: "s1", directory: "/a" })
	expect(
		toHostEvent({ type: "session.deleted", data: { sessionID: "s1" } }),
	).toEqual({ type: "session.deleted", sessionID: "s1" })
})

test.each([
	null,
	undefined,
	"str",
	42,
	{},
	{ type: "x" },
	{ type: "x", data: null },
	{ type: "x", data: "s1" },
	{ type: "x", data: { sessionID: 7 } },
	{ type: 1, data: { sessionID: "s1" } },
])("toHostEvent skips malformed input %p", (raw) => {
	expect(toHostEvent(raw)).toBeUndefined()
})

test("toHostEvent ignores a non-string directory", () => {
	expect(
		toHostEvent({
			type: "t",
			data: { sessionID: "s" },
			location: { directory: 5 },
		}),
	).toEqual({ type: "t", sessionID: "s" })
})

test("toDirectory returns undefined for malformed sessions", () => {
	expect(toDirectory({ location: { directory: "/a" } })).toBe("/a")
	for (const raw of [null, "x", {}, { location: null }, { location: {} }])
		expect(toDirectory(raw)).toBeUndefined()
})

test("toTurns keeps user/assistant text only and survives malformed messages", () => {
	const turns = toTurns([
		{ type: "user", text: "hi" },
		{
			type: "assistant",
			content: [
				{ type: "reasoning", text: "secret thought" },
				{ type: "text", text: "hello " },
				{ type: "tool", text: "tool output" },
				{ type: "text", text: "there" },
				null,
				{ type: "text", text: 3 },
			],
		},
		{ type: "shell", text: "ls" },
		{ type: "user", text: 5 },
		{ type: "assistant", content: "oops" },
		null,
		"x",
	])
	expect(turns).toEqual([
		{ role: "user", text: "hi" },
		{ role: "assistant", text: "hello there" },
	])
	expect(toTurns(null)).toEqual([])
})
