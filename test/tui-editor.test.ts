import { expect, test } from "bun:test"
import { isPromptEditor } from "../src/tui/editor"

function valid(extra: object = {}) {
	const reads = { plainText: 0 }
	const e = {
		get plainText() {
			reads.plainText++
			return ""
		},
		placeholder: null,
		insertText() {},
		...extra,
	}
	return { e, reads }
}

test("a valid editor is accepted", () => {
	expect(isPromptEditor(valid().e)).toBe(true)
})

test("the guard never reads plainText", () => {
	const { e, reads } = valid()
	isPromptEditor(e)
	expect(reads.plainText).toBe(0)
})

test("a destroyed editor is rejected without touching plainText", () => {
	const reads = { n: 0 }
	const e = {
		isDestroyed: true,
		get plainText(): string {
			reads.n++
			throw new Error("destroyed")
		},
		placeholder: null,
		insertText() {},
	}
	expect(isPromptEditor(e)).toBe(false)
	expect(reads.n).toBe(0)
})

test("missing members are rejected", () => {
	expect(isPromptEditor(null)).toBe(false)
	expect(isPromptEditor("x")).toBe(false)
	expect(isPromptEditor({ placeholder: null, insertText() {} })).toBe(false)
	expect(isPromptEditor({ plainText: "", placeholder: null })).toBe(false)
	expect(isPromptEditor({ plainText: "", insertText() {} })).toBe(false)
})

test("insertText of the wrong type is rejected", () => {
	expect(
		isPromptEditor({ plainText: "", placeholder: null, insertText: 1 }),
	).toBe(false)
})

test("a single-line input (maxLength) is rejected", () => {
	expect(isPromptEditor(valid({ maxLength: 10 }).e)).toBe(false)
})
