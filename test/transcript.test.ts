import { expect, test } from "bun:test"
import { redactSecrets } from "../src/core/redact"
import { buildTranscript } from "../src/core/transcript"
import type { Turn } from "../src/core/types"

const u = (text: string): Turn => ({ role: "user", text })
const a = (text: string): Turn => ({ role: "assistant", text })
const opts = { contextTurns: 3, maxContextChars: 4000 }

test("redacts token-like secrets and keeps surrounding text", () => {
	for (const s of [
		"sk-abcdefghijklmnop1234",
		`ghp_${"a".repeat(36)}`,
		"AKIAABCDEFGHIJKLMNOP",
		"xoxb-1234567890-abc",
		"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4f",
	])
		expect(redactSecrets(`token ${s} end`)).toBe("token [REDACTED] end")
})

test("redacts bearer tokens keeping the scheme", () => {
	expect(
		redactSecrets("Authorization: Bearer abcdefghijklmnopqrstuvwxyz"),
	).toBe("Authorization: Bearer [REDACTED]")
})

test("redacts key=value credentials", () => {
	expect(redactSecrets("password = hunter2 ok")).toBe("password=[REDACTED] ok")
})

test("redacts PEM private key blocks", () => {
	expect(
		redactSecrets(
			"-----BEGIN RSA PRIVATE KEY-----\nAAA\n-----END RSA PRIVATE KEY-----",
		),
	).toBe("[REDACTED]")
})

test("leaves clean text untouched", () => {
	expect(redactSecrets("nada secreto aquí")).toBe("nada secreto aquí")
})

test("redaction is linear-time on adversarial input", () => {
	const start = performance.now()
	redactSecrets("sk-".repeat(200_000 / 3))
	expect(performance.now() - start).toBeLessThan(200)
})

test("keeps the last contextTurns turns", () => {
	const turns = [
		u("a"),
		a("b"),
		u("c"),
		a("d"),
		u("e"),
		a("f"),
		u("g"),
		a("¿Cuál prefieres?"),
	]
	expect(buildTranscript(turns, opts)).toBe(
		"User: c\nAssistant: d\nUser: e\nAssistant: f\nUser: g\nAssistant: ¿Cuál prefieres?",
	)
})

test("groups consecutive same-role messages into turns", () => {
	const turns = [u("a"), a("b"), a("b2"), u("c"), u("d"), a("e")]
	expect(
		buildTranscript(turns, { contextTurns: 2, maxContextChars: 4000 }),
	).toBe("User: c\nUser: d\nAssistant: e")
})

test("caps per message: user keeps head, assistant keeps tail", () => {
	const long = buildTranscript(
		[u("U".repeat(50)), a(`${"x".repeat(40)}¿Sigo?`)],
		{
			contextTurns: 1,
			maxContextChars: 40,
		},
	)
	expect(long).toBe(
		`User: ${"U".repeat(19)}…\nAssistant: …${"x".repeat(13)}¿Sigo?`,
	)
})

test("redacts before building and collapses whitespace", () => {
	expect(buildTranscript([u("key sk-abcdefghijklmnop1234")], opts)).toBe(
		"User: key [REDACTED]",
	)
	expect(buildTranscript([u("a \n\t b")], opts)).toBe("User: a b")
})

test("empty input gives empty transcript", () => {
	expect(buildTranscript([], opts)).toBe("")
})
