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

test("redacts an unterminated PEM block to end of input", () => {
	expect(redactSecrets("x -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg")).toBe(
		"x [REDACTED]",
	)
})

test("redacts quoted and prefixed credentials", () => {
	expect(redactSecrets("access_token=abc123 ok")).toBe(
		"access_token=[REDACTED] ok",
	)
	expect(redactSecrets('{"password": "my secret pass", "a": 1}')).toBe(
		'{"password=[REDACTED], "a": 1}',
	)
	expect(redactSecrets("{'password': 'hunter2', 'a': 1}")).toBe(
		"{'password=[REDACTED], 'a': 1}",
	)
})

// Sizes chosen so a quadratic regex would take seconds; linear takes milliseconds.
const adversarial: [string, string][] = [
	["sk-", "sk-".repeat(70_000)],
	["PEM BEGIN without END", "-----BEGIN PRIVATE KEY-----".repeat(20_000)],
	["JWT eyJ-", "eyJ-".repeat(100_000)],
	["key-prefix run", "a-".repeat(100_000)],
]
for (const [name, input] of adversarial)
	test(`redaction is linear-time: ${name}`, () => {
		const start = performance.now()
		redactSecrets(input)
		expect(performance.now() - start).toBeLessThan(250)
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

test("keeps a leading assistant message and tolerates large contextTurns", () => {
	expect(
		buildTranscript([a("x"), u("y")], {
			contextTurns: 9,
			maxContextChars: 4000,
		}),
	).toBe("Assistant: x\nUser: y")
	expect(
		buildTranscript([a("x"), u("y"), a("z")], {
			contextTurns: 1,
			maxContextChars: 4000,
		}),
	).toBe("User: y\nAssistant: z")
})

test("skips messages empty after trimming", () => {
	expect(buildTranscript([u("  \n"), a("hi")], opts)).toBe("Assistant: hi")
})

test("truncation never splits a surrogate pair", () => {
	// cap = 4: head cut at 3 lands between the halves of 😀
	const head = buildTranscript([u("ab😀cd")], {
		contextTurns: 1,
		maxContextChars: 8,
	})
	expect(head).toBe("User: ab…")
	// tail cut starts at the low half of 😀
	const tail = buildTranscript([a("ab😀cd")], {
		contextTurns: 1,
		maxContextChars: 8,
	})
	expect(tail).toBe("Assistant: …cd")
})

test("empty input gives empty transcript", () => {
	expect(buildTranscript([], opts)).toBe("")
})
