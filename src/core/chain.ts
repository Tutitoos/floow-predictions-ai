import type { ModelRef } from "./types"

export type Attempt = {
	model: ModelRef
	outcome: "ok" | "empty" | "error" | "timeout"
	ms: number
}
export type Generate = (model: ModelRef, signal: AbortSignal) => Promise<string>

/** Tries models in order until one yields an acceptable suggestion. Never rejects. */
export async function runChain(
	models: readonly ModelRef[],
	generate: Generate,
	accept: (raw: string) => string | undefined,
	opts: { timeoutMs: number; signal: AbortSignal },
): Promise<{ text?: string; model?: ModelRef; attempts: Attempt[] }> {
	const attempts: Attempt[] = []
	for (const model of models) {
		if (opts.signal.aborted) break
		const signal = AbortSignal.any([
			opts.signal,
			AbortSignal.timeout(opts.timeoutMs),
		])
		const start = performance.now()
		const { promise: aborted, reject } = Promise.withResolvers<never>()
		const onAbort = () => reject(signal.reason)
		signal.addEventListener("abort", onAbort, { once: true })
		aborted.catch(() => {}) // no unhandled rejection when generate wins
		let outcome: Attempt["outcome"]
		let text: string | undefined
		try {
			// Race so a provider call that ignores the signal cannot hang the chain.
			const raw = await Promise.race([generate(model, signal), aborted])
			text = accept(raw)
			outcome = text === undefined ? "empty" : "ok"
		} catch {
			const timedOut =
				!opts.signal.aborted && signal.reason?.name === "TimeoutError"
			outcome = timedOut ? "timeout" : "error"
		} finally {
			signal.removeEventListener("abort", onAbort)
		}
		attempts.push({ model, outcome, ms: performance.now() - start })
		if (text !== undefined) return { text, model, attempts }
	}
	return { attempts }
}
