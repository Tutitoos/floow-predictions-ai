import { expect, test } from "bun:test"
import { createGhostController, type GhostIO } from "../src/core/controller"
import type { Suggestion } from "../src/core/types"

function setup(
	opts: {
		routed?: { serverID: string; sessionID: string } | undefined
		latest?: (s: string, id: string) => Promise<Suggestion | undefined>
	} = {},
) {
	const st = {
		text: "",
		active: true,
		routed: "routed" in opts ? opts.routed : { serverID: "l", sessionID: "s" },
	}
	const calls: string[] = []
	const io: GhostIO = {
		text: () => st.text,
		active: () => st.active,
		setGhost: (t) => calls.push(`set:${t}`),
		clearGhost: () => calls.push("clear"),
		insert: (t) => calls.push(`insert:${t}`),
		routed: () => st.routed,
		fetchLatest: opts.latest ?? (async () => undefined),
	}
	return { st, calls, c: createGhostController(io) }
}
const sug = (turn: number, text = "t", sessionID = "s", serverID = "l") =>
	({
		kind: "suggestion",
		serverID,
		suggestion: { sessionID, turn, text },
	}) as const

test("hasSuggestion: false before, true after a suggestion, false after accept or cleared", () => {
	const { c } = setup()
	expect(c.hasSuggestion()).toBe(false)
	c.onEvent(sug(1, "hello"))
	expect(c.hasSuggestion()).toBe(true)
	expect(c.accept()).toBe(true)
	expect(c.hasSuggestion()).toBe(false)
	c.onEvent(sug(2, "again"))
	expect(c.hasSuggestion()).toBe(true)
	c.onEvent({ kind: "cleared", serverID: "l", sessionID: "s" })
	expect(c.hasSuggestion()).toBe(false)
})
test("drop forgets the suggestion: no ghost, no Tab, no re-show of the same turn", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	c.drop()
	expect(calls).toEqual(["set:hello", "clear"])
	expect(c.hasSuggestion()).toBe(false)
	expect(c.canAccept()).toBe(false)
	expect(c.accept()).toBe(false)
	c.onEvent(sug(1, "hello"))
	expect(c.hasSuggestion()).toBe(false)
	c.onEvent(sug(2, "next"))
	expect(c.canAccept()).toBe(true)
})
test("a cleared that arrives while latest is in flight discards the fetched suggestion", async () => {
	const fetched = Promise.withResolvers<Suggestion | undefined>()
	const { c, calls } = setup({ latest: () => fetched.promise })
	const route = c.onRouteChanged()
	c.onEvent({ kind: "cleared", serverID: "l", sessionID: "s" })
	fetched.resolve({ sessionID: "s", turn: 1, text: "stale" })
	await route
	expect(calls).toEqual([])
	expect(c.canAccept()).toBe(false)
	c.onEvent(sug(2, "fresh"))
	expect(calls).toEqual(["set:fresh"])
})
test("drop with nothing held does nothing", () => {
	const { c, calls } = setup()
	c.drop()
	expect(calls).toEqual([])
})
test("shows a suggestion for the routed session", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	expect(calls).toEqual(["set:hello"])
	expect(c.canAccept()).toBe(true)
})
test("ignores another session or server", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "a", "other"))
	c.onEvent(sug(1, "a", "s", "remote"))
	expect(calls).toEqual([])
	expect(c.canAccept()).toBe(false)
})
test("ignores everything with no routed session", () => {
	const { c, calls } = setup({ routed: undefined })
	c.onEvent(sug(1))
	expect(calls).toEqual([])
})
test("does not show over a non-empty composer", () => {
	const { c, calls, st } = setup()
	st.text = "typing"
	c.onEvent(sug(1))
	expect(calls).toEqual([])
})
test("typing clears; emptying re-shows the latest suggestion", () => {
	const { c, calls, st } = setup()
	c.onEvent(sug(1, "hello"))
	st.text = "a"
	c.onTextChanged()
	st.text = ""
	c.onTextChanged()
	expect(calls).toEqual(["set:hello", "clear", "set:hello"])
})
test("same string is not set twice", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	c.onEvent(sug(1, "hello"))
	expect(calls).toEqual(["set:hello"])
})
test("cleared for the routed session clears and forgets", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	c.onEvent({ kind: "cleared", serverID: "l", sessionID: "s" })
	expect(calls).toEqual(["set:hello", "clear"])
	expect(c.canAccept()).toBe(false)
})
test("cleared for another session or server is ignored", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	c.onEvent({ kind: "cleared", serverID: "l", sessionID: "other" })
	c.onEvent({ kind: "cleared", serverID: "r", sessionID: "s" })
	expect(calls).toEqual(["set:hello"])
})
test("an older turn never overwrites a newer one", () => {
	const { c, calls } = setup()
	c.onEvent(sug(5, "new"))
	c.onEvent(sug(4, "old"))
	expect(calls).toEqual(["set:new"])
})
test("a newer turn replaces the ghost", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "a"))
	c.onEvent(sug(2, "b"))
	expect(calls).toEqual(["set:a", "set:b"])
})
test("accept inserts, clears, never more, and is one-shot", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	expect(c.accept()).toBe(true)
	expect(calls).toEqual(["set:hello", "clear", "insert:hello"])
	expect(c.canAccept()).toBe(false)
	expect(c.accept()).toBe(false)
})
test("accept is refused when the composer is not active or has text", () => {
	const { c, st } = setup()
	c.onEvent(sug(1, "hello"))
	st.active = false
	expect(c.canAccept()).toBe(false)
	expect(c.accept()).toBe(false)
	st.active = true
	st.text = "x"
	expect(c.accept()).toBe(false)
})
test("blur clears the ghost and focus restores it", () => {
	const { c, calls, st } = setup()
	c.onEvent(sug(1, "hello"))
	st.active = false
	c.onTextChanged()
	st.active = true
	c.onTextChanged()
	expect(calls).toEqual(["set:hello", "clear", "set:hello"])
})

test("route change fetches latest and shows it", async () => {
	const asked: string[] = []
	const { c, calls } = setup({
		latest: async (srv, id) => {
			asked.push(`${srv}/${id}`)
			return { sessionID: id, turn: 3, text: "fetched" }
		},
	})
	await c.onRouteChanged()
	expect(asked).toEqual(["l/s"])
	expect(calls).toEqual(["set:fetched"])
})
test("route change drops the previous ghost and state", async () => {
	const { c, calls, st } = setup()
	c.onEvent(sug(7, "old"))
	st.routed = { serverID: "l", sessionID: "t" }
	await c.onRouteChanged()
	expect(calls).toEqual(["set:old", "clear"])
	expect(c.canAccept()).toBe(false)
	// the turn floor was reset: a lower turn is accepted in the new session
	c.onEvent(sug(1, "new", "t"))
	expect(calls.at(-1)).toBe("set:new")
})
test("route change with nothing routed fetches nothing", async () => {
	let n = 0
	const { c } = setup({
		routed: undefined,
		latest: async () => {
			n++
			return undefined
		},
	})
	await c.onRouteChanged()
	expect(n).toBe(0)
})
test("no suggestion from latest shows nothing", async () => {
	const { c, calls } = setup()
	await c.onRouteChanged()
	expect(calls).toEqual([])
})
test("a fetch resolved after another route change is dropped", async () => {
	let release: (s: Suggestion) => void = () => {}
	const first = new Promise<Suggestion | undefined>((r) => {
		release = r
	})
	let n = 0
	const { c, calls, st } = setup({
		latest: () => (n++ === 0 ? first : Promise.resolve(undefined)),
	})
	const p = c.onRouteChanged()
	st.routed = { serverID: "l", sessionID: "t" }
	await c.onRouteChanged()
	release({ sessionID: "s", turn: 1, text: "late" })
	await p
	expect(calls).not.toContain("set:late")
})
test("a fetch resolved after the user typed is dropped", async () => {
	let release: (s: Suggestion) => void = () => {}
	const pending = new Promise<Suggestion | undefined>((r) => {
		release = r
	})
	const { c, calls, st } = setup({ latest: () => pending })
	const p = c.onRouteChanged()
	st.text = "a"
	c.onTextChanged()
	st.text = ""
	c.onTextChanged()
	release({ sessionID: "s", turn: 1, text: "late" })
	await p
	expect(calls).not.toContain("set:late")
})
test("a fetched suggestion older than a pushed one is ignored", async () => {
	let release: (s: Suggestion) => void = () => {}
	const pending = new Promise<Suggestion | undefined>((r) => {
		release = r
	})
	const { c, calls } = setup({ latest: () => pending })
	const p = c.onRouteChanged()
	c.onEvent(sug(5, "pushed"))
	release({ sessionID: "s", turn: 4, text: "stale" })
	await p
	expect(calls).toEqual(["set:pushed"])
})
test("a fetched suggestion for a different session is ignored", async () => {
	const { c, calls } = setup({
		latest: async () => ({ sessionID: "zzz", turn: 1, text: "x" }),
	})
	await c.onRouteChanged()
	expect(calls).toEqual([])
})
test("a failing fetch is swallowed", async () => {
	const { c, calls } = setup({
		latest: async () => {
			throw new Error("down")
		},
	})
	await c.onRouteChanged()
	expect(calls).toEqual([])
})

function deferred() {
	let release: (s: Suggestion | undefined) => void = () => {}
	const promise = new Promise<Suggestion | undefined>((r) => {
		release = r
	})
	return { promise, release }
}

test("focus toggle during a route fetch keeps the fetched suggestion", async () => {
	const d = deferred()
	const { c, calls } = setup({ latest: () => d.promise })
	const p = c.onRouteChanged()
	c.onFocusChanged()
	c.onFocusChanged()
	d.release({ sessionID: "s", turn: 1, text: "fetched" })
	await p
	expect(calls).toEqual(["set:fetched"])
})
test("typing during a route fetch still drops it", async () => {
	const d = deferred()
	const { c, calls, st } = setup({ latest: () => d.promise })
	const p = c.onRouteChanged()
	st.text = "a"
	c.onTextChanged()
	st.text = ""
	d.release({ sessionID: "s", turn: 1, text: "late" })
	await p
	expect(calls).toEqual([])
})
test("repeated focus events with a shown ghost set it once", () => {
	const { c, calls } = setup()
	c.onEvent(sug(1, "hello"))
	c.onFocusChanged()
	c.onFocusChanged()
	expect(calls).toEqual(["set:hello"])
})
test("blur clears via the focus path", () => {
	const { c, calls, st } = setup()
	c.onEvent(sug(1, "hello"))
	st.active = false
	c.onFocusChanged()
	expect(calls).toEqual(["set:hello", "clear"])
})
test("the same turn after accept is ignored, a higher one is shown", async () => {
	const { c, calls } = setup({
		latest: async () => ({ sessionID: "s", turn: 1, text: "hello" }),
	})
	c.onEvent(sug(1, "hello"))
	c.accept()
	await c.onRouteChanged()
	c.onEvent(sug(1, "hello"))
	expect(calls).toEqual(["set:hello", "clear", "insert:hello"])
	c.onEvent(sug(2, "next"))
	expect(calls.at(-1)).toBe("set:next")
})
test("cleared then the same turn pushed again is ignored", () => {
	const { c, calls } = setup()
	c.onEvent(sug(3, "hello"))
	c.onEvent({ kind: "cleared", serverID: "l", sessionID: "s" })
	c.onEvent(sug(3, "hello"))
	expect(calls).toEqual(["set:hello", "clear"])
})
test("reconnect forgets consumed turns", async () => {
	const { c, calls } = setup({
		latest: async () => ({ sessionID: "s", turn: 1, text: "again" }),
	})
	c.onEvent(sug(1, "x"))
	c.accept()
	await c.onReconnected()
	expect(calls.at(-1)).toBe("set:again")
})
test("A -> B -> A: the stale first fetch is dropped, the second applies", async () => {
	const first = deferred()
	let n = 0
	const { c, calls, st } = setup({
		latest: () =>
			n++ === 0
				? first.promise
				: Promise.resolve({ sessionID: "s", turn: 2, text: "second" }),
	})
	const p1 = c.onRouteChanged()
	st.routed = { serverID: "l", sessionID: "b" }
	await c.onRouteChanged()
	st.routed = { serverID: "l", sessionID: "s" }
	await c.onRouteChanged()
	first.release({ sessionID: "s", turn: 1, text: "first" })
	await p1
	expect(calls).toEqual(["set:second"])
})
