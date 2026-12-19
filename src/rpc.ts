import { Rpc } from "@opencode/plugin/rpc"

// Schemas are inline: `Rpc.define` needs literal types, which a shared plain const would widen.
// No `pattern`: opencode 2.6.3 disables patterns in RPC schemas and rejects the event at emit time.
export const Predictions = Rpc.define({
	id: "floow-predictions-ai",
	methods: {
		predict: {
			input: {
				type: "object",
				properties: {
					sessionID: {
						type: "string",
						minLength: 1,
						maxLength: 128,
					},
				},
				required: ["sessionID"],
				additionalProperties: false,
			},
			output: {
				type: "object",
				properties: { status: { type: "string" } },
				required: ["status"],
				additionalProperties: false,
			},
		},
		latest: {
			input: {
				type: "object",
				properties: {
					sessionID: {
						type: "string",
						minLength: 1,
						maxLength: 128,
					},
				},
				required: ["sessionID"],
				additionalProperties: false,
			},
			output: {
				type: "object",
				properties: { text: { type: "string" }, turn: { type: "integer" } },
				required: ["text", "turn"],
				additionalProperties: false,
			},
		},
	},
	events: {
		suggestion: {
			schema: {
				type: "object",
				properties: {
					sessionID: {
						type: "string",
						minLength: 1,
						maxLength: 128,
					},
					turn: { type: "integer" },
					text: { type: "string" },
				},
				required: ["sessionID", "turn", "text"],
				additionalProperties: false,
			},
		},
		cleared: {
			schema: {
				type: "object",
				properties: {
					sessionID: {
						type: "string",
						minLength: 1,
						maxLength: 128,
					},
				},
				required: ["sessionID"],
				additionalProperties: false,
			},
		},
	},
})
