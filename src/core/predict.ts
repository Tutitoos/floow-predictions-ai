// What the `predict` RPC answers; `/predict` in both clients turns it into one short notice.
export type PredictStatus = "shown" | "none" | "busy" | "disabled"

export type PredictNotice = {
	variant: "info" | "success" | "error"
	message: string
}

const STATUSES: ReadonlySet<string> = new Set([
	"shown",
	"none",
	"busy",
	"disabled",
])

/** The RPC result is external data: anything unexpected means the call did not work. */
export function parsePredictStatus(raw: unknown): PredictStatus | undefined {
	const status =
		typeof raw === "object" && raw !== null
			? Reflect.get(raw, "status")
			: undefined
	return typeof status === "string" && STATUSES.has(status)
		? (status as PredictStatus)
		: undefined
}

/** `undefined` for `shown`: the ghost text itself is the feedback. */
export function predictNotice(
	status: PredictStatus | undefined,
): PredictNotice | undefined {
	switch (status) {
		case "shown":
			return undefined
		case "busy":
			return { variant: "info", message: "A prediction is already running" }
		case "none":
			return { variant: "info", message: "No prediction this time" }
		case "disabled":
			return { variant: "info", message: "Predictions are turned off" }
		default:
			return { variant: "error", message: "Could not reach the predictor" }
	}
}
