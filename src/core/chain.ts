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

/** Tries models in order until one yields an acceptable suggestion. Never rejects. */
export async function runChain(
	models: readonly ModelRef[],
	generate: Generate,
	accept: (raw: string) => string | undefined,
	deadline: AbortSignal,
	attemptMs?: number,
): Promise<{ text?: string; model?: ModelRef; attempts: Attempt[] }> {
	const attempts: Attempt[] = []
	for (const model of models) {
		if (deadline.aborted) break
		// The last model can use any time saved by earlier failures.
		const signal =
			attemptMs !== undefined && attempts.length < models.length - 1
				? AbortSignal.any([deadline, AbortSignal.timeout(attemptMs)])
				: deadline
		const start = performance.now()
		const { promise: aborted, reject } = Promise.withResolvers<never>()
		const onAbort = () => reject(signal.reason)
		signal.addEventListener("abort", onAbort, { once: true })
		aborted.catch(() => {}) // no unhandled rejection when generate wins
		const attempt: Attempt = { model, outcome: "error", ms: 0 }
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
		attempts.push(attempt)
		if (text !== undefined) return { text, model, attempts }
	}
	return { attempts }
}
