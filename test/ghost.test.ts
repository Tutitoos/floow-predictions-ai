import { expect, test } from "bun:test"
import { decideGhost, type GhostState } from "../src/core/ghost"

const ok: GhostState = {
	suggestion: { sessionID: "s", turn: 1, text: "hello" },
	activeSessionID: "s",
	composerText: "  ",
	composerActive: true,
}

test("shows text when all conditions hold", () =>
	expect(decideGhost(ok)).toBe("hello"))
test("no suggestion", () =>
	expect(decideGhost({ ...ok, suggestion: undefined })).toBeUndefined())
test("other session", () =>
	expect(decideGhost({ ...ok, activeSessionID: "t" })).toBeUndefined())
test("no active session", () =>
	expect(decideGhost({ ...ok, activeSessionID: undefined })).toBeUndefined())
test("composer inactive", () =>
	expect(decideGhost({ ...ok, composerActive: false })).toBeUndefined())
test("composer has text", () =>
	expect(decideGhost({ ...ok, composerText: "hi" })).toBeUndefined())
