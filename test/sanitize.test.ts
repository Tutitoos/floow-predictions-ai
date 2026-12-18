import { expect, test } from "bun:test"
import { parseSuggestion } from "../src/core/sanitize"

test("parseSuggestion", () => {
	expect(parseSuggestion("Prefiero logging.", 200)).toBe("Prefiero logging.")
	expect(parseSuggestion('  "Sí, hazlo"  ', 200)).toBe("Sí, hazlo")
	expect(parseSuggestion("User: Sí, hazlo", 200)).toBe("Sí, hazlo")
	expect(parseSuggestion("Usuario: vale", 200)).toBe("vale")
	expect(parseSuggestion("\n\nprimera\nsegunda", 200)).toBe("primera")
	expect(parseSuggestion("NONE", 200)).toBeUndefined()
	expect(parseSuggestion("none.", 200)).toBeUndefined()
	expect(parseSuggestion("   ", 200)).toBeUndefined()
	expect(parseSuggestion("a\u001b[31mb\u0007c", 200)).toBe("abc")
	expect(parseSuggestion("ok\u202Eevil", 200)).toBe("okevil")
	expect(parseSuggestion("uno dos tres cuatro", 12)).toBe("uno dos")
	expect(parseSuggestion("x".repeat(300), 200)?.length).toBe(200)
})

test("parseSuggestion drops Unicode line separators", () => {
	expect(parseSuggestion("hello\u2028rm -rf /", 200)).toBe("hellorm -rf /")
	expect(parseSuggestion("a\u2029b", 200)).toBe("ab")
})

test("parseSuggestion never cuts an emoji in half", () => {
	expect(parseSuggestion("😀😀", 3)).toBe("😀")
	expect(parseSuggestion("ok 😀😀", 5)).toBe("ok")
})

test("parseSuggestion drops a lone quote", () => {
	for (const q of ['"', "'", "`", "«"])
		expect(parseSuggestion(q, 200)).toBeUndefined()
})
