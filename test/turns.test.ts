import { expect, test } from "bun:test"
import {
	claimGlobal,
	releaseGlobal,
	SuggestionStore,
	TurnGate,
} from "../src/core/turns"

const sug = (sessionID: string, text = "x") => ({ sessionID, turn: 1, text })

test("second start aborts the first and invalidates its token", () => {
	const g = new TurnGate()
	const a = g.start("s")
	const b = g.start("s")
	expect(a.signal.aborted).toBe(true)
	expect(b.signal.aborted).toBe(false)
	expect(g.isCurrent("s", a.token)).toBe(false)
	expect(g.isCurrent("s", b.token)).toBe(true)
})

test("cancel aborts and invalidates", () => {
	const g = new TurnGate()
	const a = g.start("s")
	g.cancel("s")
	expect(a.signal.aborted).toBe(true)
	expect(g.isCurrent("s", a.token)).toBe(false)
})

test("sessions are independent", () => {
	const g = new TurnGate()
	const a = g.start("a")
	const b = g.start("b")
	g.cancel("a")
	expect(b.signal.aborted).toBe(false)
	expect(g.isCurrent("b", b.token)).toBe(true)
	expect(a.signal.aborted).toBe(true)
})

test("tokens strictly increase across sessions", () => {
	const g = new TurnGate()
	const x = g.start("a").token
	const y = g.start("b").token
	const z = g.start("a").token
	expect(y).toBeGreaterThan(x)
	expect(z).toBeGreaterThan(y)
})

test("isCurrent is false after cancelAll and for unknown sessions", () => {
	const g = new TurnGate()
	const a = g.start("a")
	g.cancelAll()
	expect(g.isCurrent("a", a.token)).toBe(false)
	expect(g.isCurrent("nope", 1)).toBe(false)
})

test("finish with the current token removes the entry", () => {
	const g = new TurnGate()
	const a = g.start("s")
	g.finish("s", a.token)
	expect(g.size).toBe(0)
	expect(g.isCurrent("s", a.token)).toBe(false)
})

test("finish with a stale token keeps the newer entry", () => {
	const g = new TurnGate()
	const a = g.start("s")
	const b = g.start("s")
	g.finish("s", a.token)
	expect(g.size).toBe(1)
	expect(g.isCurrent("s", b.token)).toBe(true)
})

test("cancelAll aborts every session", () => {
	const g = new TurnGate()
	const a = g.start("a")
	const b = g.start("b")
	g.cancelAll()
	expect(a.signal.aborted && b.signal.aborted).toBe(true)
	expect(g.size).toBe(0)
})

test("start+cancel x1000 leaves no entries", () => {
	const g = new TurnGate()
	for (let i = 0; i < 1000; i++) {
		g.start(`s${i}`)
		g.cancel(`s${i}`)
	}
	expect(g.size).toBe(0)
})

test("claimGlobal is exclusive until released and visible on the global key", () => {
	const key = Symbol.for("floow-predictions-ai.inflight")
	try {
		expect(claimGlobal("k")).toBe(true)
		expect(claimGlobal("k")).toBe(false)
		const set: unknown = Reflect.get(globalThis, key)
		expect(set instanceof Set && set.has("k")).toBe(true)
		releaseGlobal("k")
		expect(claimGlobal("k")).toBe(true)
	} finally {
		releaseGlobal("k")
	}
})

test("store evicts least recently set or read", () => {
	const s = new SuggestionStore(2)
	s.set(sug("a"))
	s.set(sug("b"))
	s.get("a")
	s.set(sug("c"))
	expect(s.get("b")).toBeUndefined()
	expect(s.get("a")).toBeDefined()
	expect(s.size).toBe(2)
})

test("set on an existing key refreshes its recency", () => {
	const s = new SuggestionStore(2)
	s.set(sug("a"))
	s.set(sug("b"))
	s.set(sug("a", "again"))
	s.set(sug("c"))
	expect(s.get("b")).toBeUndefined()
	expect(s.get("a")?.text).toBe("again")
})

test("set on same session replaces", () => {
	const s = new SuggestionStore(2)
	s.set(sug("a", "one"))
	s.set(sug("a", "two"))
	expect(s.size).toBe(1)
	expect(s.get("a")?.text).toBe("two")
})

test("delete removes; default max is 200", () => {
	const s = new SuggestionStore()
	for (let i = 0; i < 201; i++) s.set(sug(`s${i}`))
	expect(s.size).toBe(200)
	expect(s.get("s0")).toBeUndefined()
	s.delete("s1")
	expect(s.size).toBe(199)
})
