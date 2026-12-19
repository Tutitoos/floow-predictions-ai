import { expect, test } from "bun:test"
import { parsePredictStatus, predictNotice } from "../src/core/predict"

test("parsePredictStatus accepts only the four statuses", () => {
	for (const s of ["shown", "none", "busy", "disabled"] as const)
		expect(parsePredictStatus({ status: s })).toBe(s)
	for (const bad of [
		undefined,
		null,
		"shown",
		{},
		{ status: 1 },
		{ status: "unknown" },
	])
		expect(parsePredictStatus(bad)).toBeUndefined()
})

test("parsePredictStatus works without Reflect (desktop plugin sandbox)", () => {
	const saved = Object.getOwnPropertyDescriptor(globalThis, "Reflect")
	Object.defineProperty(globalThis, "Reflect", {
		value: undefined,
		configurable: true,
	})
	try {
		expect(parsePredictStatus({ status: "busy" })).toBe("busy")
	} finally {
		if (saved) Object.defineProperty(globalThis, "Reflect", saved)
	}
})

test("only a miss produces a notice; a failed call is an error", () => {
	expect(predictNotice("shown")).toBeUndefined()
	for (const s of ["none", "busy", "disabled"] as const)
		expect(predictNotice(s)?.variant).toBe("info")
	expect(predictNotice(undefined)?.variant).toBe("error")
})
