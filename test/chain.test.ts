import { expect, test } from "bun:test"
import { type Generate, runChain } from "../src/core/chain"
import type { ModelRef } from "../src/core/types"

const a: ModelRef = { providerID: "p", id: "a" }
const b: ModelRef = { providerID: "p", id: "b" }
const accept = (raw: string) => (raw === "NONE" ? undefined : raw)
const run = (g: Generate, signal = new AbortController().signal) =>
	runChain(
		[a, b],
		g,
		accept,
		AbortSignal.any([signal, AbortSignal.timeout(20)]),
	)
const outcomes = (r: { attempts: { outcome: string }[] }) =>
	r.attempts.map((t) => t.outcome)

test("first model ok skips the second", async () => {
	const called: string[] = []
	const r = await run(async (m) => {
		called.push(m.id)
		return "hola"
	})
	expect(r.text).toBe("hola")
	expect(r.model).toEqual(a)
	expect(outcomes(r)).toEqual(["ok"])
	expect(called).toEqual(["a"])
})

test("throwing model falls back", async () => {
	const r = await run(async (m) => {
		if (m.id === "a") throw new Error("boom")
		return "vale"
	})
	expect(outcomes(r)).toEqual(["error", "ok"])
	expect(r.text).toBe("vale")
})

test("rejected accept is an error attempt", async () => {
	const r = await runChain(
		[a],
		async () => "x",
		() => {
			throw new Error("bad")
		},
		new AbortController().signal,
	)
	expect(outcomes(r)).toEqual(["error"])
})

test("unacceptable output is empty and falls back", async () => {
	const r = await run(async (m) => (m.id === "a" ? "NONE" : "vale"))
	expect(outcomes(r)).toEqual(["empty", "ok"])
})

test("expiry aborts the attempt without starting another model", async () => {
	let seen: AbortSignal | undefined
	const r = await run((m, s) => {
		if (m.id === "b") return Promise.resolve("vale")
		seen = s
		return new Promise<string>(() => {})
	})
	expect(outcomes(r)).toEqual(["timeout"])
	expect(seen?.aborted).toBe(true)
})

test("generate ignoring its signal cannot hang the chain", async () => {
	const r = await run(() => new Promise<string>(() => {}))
	expect(outcomes(r)).toEqual(["timeout"])
	expect(r.text).toBeUndefined()
})

test("outer abort during first stops the chain", async () => {
	const ctl = new AbortController()
	const called: string[] = []
	const p = run((m) => {
		called.push(m.id)
		return new Promise<string>(() => {})
	}, ctl.signal)
	ctl.abort() // runChain calls generate synchronously, so "a" is already in flight
	const r = await p
	expect(r.text).toBeUndefined()
	expect(called).toEqual(["a"])
	expect(r.attempts.length).toBe(1)
})

test("already aborted signal makes no attempt", async () => {
	const ctl = new AbortController()
	ctl.abort()
	let calls = 0
	const r = await run(async () => {
		calls++
		return "x"
	}, ctl.signal)
	expect(r).toEqual({ attempts: [] })
	expect(calls).toBe(0)
})

test("all failing yields no text", async () => {
	const r = await run(async () => {
		throw new Error("x")
	})
	expect(r.attempts.length).toBe(2)
	expect(r.text).toBeUndefined()
})
