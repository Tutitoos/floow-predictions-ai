import type { ModelRef } from "./types"

export type Attempt = {
	model: ModelRef
	outcome: "ok" | "empty" | "error" | "timeout"
	reason?: string
	status?: number
	ms: number
}
export type Generate = (model: ModelRef, signal: AbortSignal) => Promise<string>

// Provider errors can include the prompt, credentials or URLs. Only emit known labels.
function failure(
	error: unknown,
	depth = 0,
): Pick<Attempt, "reason" | "status"> {
	if (!error || typeof error !== "object") return { reason: "unknown" }
	const message =
		"message" in error && typeof error.message === "string" ? error.message : ""
	const status = "status" in error ? error.status : undefined
	const code = "reason" in error ? error.reason : undefined
	let reason = "unknown"
	if (/generate_content_free_tier_requests/i.test(message))
		reason = "free_tier_quota"
	else if (/quota exceeded|exceeded your current quota/i.test(message))
		reason = "quota"
	else if (/usage limit/i.test(message)) reason = "usage_limit"
	else if (status === 429 || /rate.limit|resource_exhausted/i.test(message))
		reason = "rate_limit"
	else if ("_tag" in error && error._tag === "ModelNotFoundError")
		reason = "model_not_found"
	else if (
		typeof code === "string" &&
		[
			"authentication",
			"rate_limit",
			"content_filter",
			"invalid_request",
			"overloaded",
			"provider",
			"Transport",
		].includes(code)
	)
		reason = code
	else if (depth < 2 && "cause" in error) return failure(error.cause, depth + 1)
	return typeof status === "number" &&
		Number.isInteger(status) &&
		status >= 100 &&
		status <= 599
		? { reason, status }
		: { reason }
}

// A slow model keeps running while the next one starts, so neither blocks the other.
const MAX_PARALLEL = 2

type Settled = { text: string | undefined; model: ModelRef }

/**
 * Tries models in order until one yields an acceptable suggestion. Never rejects.
 * With `hedgeMs`, a model still pending after that long is not cut: the next model
 * starts beside it (at most MAX_PARALLEL in flight) and the first acceptable text wins.
 * A failed attempt starts the next model immediately. `deadline` bounds everything.
 */
export async function runChain(
	models: readonly ModelRef[],
	generate: Generate,
	accept: (raw: string) => string | undefined,
	deadline: AbortSignal,
	hedgeMs?: number,
): Promise<{ text?: string; model?: ModelRef; attempts: Attempt[] }> {
	const attempts: Attempt[] = []
	const stop = new AbortController()
	const signal = AbortSignal.any([deadline, stop.signal])
	const pending = new Set<Promise<Settled>>()
	let next = 0

	const attemptOne = async (attempt: Attempt): Promise<Settled> => {
		const { model } = attempt
		const start = performance.now()
		const { promise: aborted, reject } = Promise.withResolvers<never>()
		const onAbort = () => reject(signal.reason)
		signal.addEventListener("abort", onAbort, { once: true })
		aborted.catch(() => {}) // no unhandled rejection when generate wins
		let text: string | undefined
		try {
			// Race so a provider call that ignores the signal cannot hang the chain.
			const raw = await Promise.race([generate(model, signal), aborted])
			text = accept(raw)
			attempt.outcome = text === undefined ? "empty" : "ok"
			if (text === undefined)
				attempt.reason = /^none\.?$/i.test(raw.trim())
					? "none"
					: "no_usable_text"
		} catch (error) {
			if (signal.aborted) {
				if (signal.reason?.name === "TimeoutError") attempt.outcome = "timeout"
				else attempt.reason = "aborted"
			} else Object.assign(attempt, failure(error))
		} finally {
			signal.removeEventListener("abort", onAbort)
		}
		attempt.ms = performance.now() - start
		return { text, model }
	}

	const launch = () => {
		const model = models[next++]
		if (!model) return
		const attempt: Attempt = { model, outcome: "error", ms: 0 }
		attempts.push(attempt) // launch order, filled in as each attempt settles
		const p: Promise<Settled> = attemptOne(attempt).finally(() =>
			pending.delete(p),
		)
		pending.add(p)
	}

	if (deadline.aborted) return { attempts }
	launch()
	let launchNow = false
	let winner: { text: string; model: ModelRef } | undefined
	while (true) {
		const canLaunch =
			next < models.length && pending.size < MAX_PARALLEL && !signal.aborted
		if (canLaunch && launchNow) {
			launchNow = false
			launch()
			continue
		}
		launchNow = false
		if (pending.size === 0) break
		const racers: Promise<Settled | "hedge">[] = [...pending]
		const hedge = Promise.withResolvers<"hedge">()
		const timer =
			canLaunch && hedgeMs !== undefined
				? setTimeout(hedge.resolve, hedgeMs, "hedge")
				: undefined
		if (timer) racers.push(hedge.promise)
		const first = await Promise.race(racers)
		clearTimeout(timer)
		if (first === "hedge") launchNow = true
		else if (first.text !== undefined) {
			winner = { text: first.text, model: first.model }
			break
		} else launchNow = true
	}
	stop.abort()
	await Promise.allSettled([...pending]) // losers record their aborted attempts
	return winner
		? { text: winner.text, model: winner.model, attempts }
		: { attempts }
}
