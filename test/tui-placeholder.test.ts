import { expect, test } from "bun:test"
import {
	createPlaceholderPainter,
	type EditorLike,
} from "../src/tui/placeholder"

function fake(initial: string | null) {
	const writes: (string | null)[] = []
	let value = initial
	const editor: EditorLike = {
		get placeholder() {
			return value
		},
		set placeholder(v) {
			writes.push(v)
			value = v
		},
		plainText: "",
		insertText() {},
	}
	return { editor, writes }
}

test("paint writes the label and the ghost", () => {
	const { editor } = fake("Ask anything")
	createPlaceholderPainter("Tab").paint(editor, "vale")
	expect(editor.placeholder).toBe(" [Tab] vale")
})

test("paint(undefined) restores the host original", () => {
	const { editor } = fake("Ask anything")
	const p = createPlaceholderPainter("Tab")
	p.paint(editor, "vale")
	p.paint(editor, undefined)
	expect(editor.placeholder).toBe("Ask anything")
})

test("a null host placeholder is restored as null", () => {
	const { editor } = fake(null)
	const p = createPlaceholderPainter("Tab")
	p.paint(editor, "vale")
	p.restore(editor)
	expect(editor.placeholder).toBeNull()
})

test("repainting the same ghost does not write", () => {
	const { editor, writes } = fake("x")
	const p = createPlaceholderPainter("Tab")
	p.paint(editor, "vale")
	p.paint(editor, "vale")
	expect(writes).toEqual([" [Tab] vale"])
})

test("a changed ghost keeps the first original", () => {
	const { editor } = fake("orig")
	const p = createPlaceholderPainter("Tab")
	p.paint(editor, "uno")
	p.paint(editor, "dos")
	p.restore(editor)
	expect(editor.placeholder).toBe("orig")
})

test("a placeholder the host set meanwhile is never clobbered", () => {
	const { editor, writes } = fake("orig")
	const p = createPlaceholderPainter("Tab")
	p.paint(editor, "vale")
	editor.placeholder = "host value"
	writes.length = 0
	p.paint(editor, undefined)
	p.restore(editor)
	expect(editor.placeholder).toBe("host value")
	expect(writes).toEqual([])
})

test("a ghost is repainted over a host rewrite and the new host value is the original", () => {
	const { editor } = fake("orig")
	const p = createPlaceholderPainter("Tab")
	p.paint(editor, "vale")
	editor.placeholder = "new host"
	p.paint(editor, "vale")
	expect(editor.placeholder).toBe(" [Tab] vale")
	p.restore(editor)
	expect(editor.placeholder).toBe("new host")
})

test("paint(undefined) with nothing painted writes nothing", () => {
	const { editor, writes } = fake("orig")
	createPlaceholderPainter("Tab").paint(editor, undefined)
	expect(writes).toEqual([])
})

test("control characters are never written", () => {
	const { editor } = fake("x")
	createPlaceholderPainter("Tab").paint(editor, "a\nb\u001b[31mc\u0000\u009d")
	expect(editor.placeholder).toBe(" [Tab] a b [31mc")
	expect(editor.placeholder).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
})

test("a ghost made only of control characters paints nothing", () => {
	const { editor, writes } = fake("orig")
	createPlaceholderPainter("Tab").paint(editor, "\n\t")
	expect(writes).toEqual([])
})
