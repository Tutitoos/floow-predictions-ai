# floow-predictions-ai

An opencode plugin that predicts the next message you will send, after each assistant turn, and shows it as ghost text in the composer. Tab inserts it into the composer. A suggestion is never sent automatically.

It works in the TUI (the suggestion is painted through the editor placeholder) and in the desktop app composer.

## Architecture

- `src/server/predictor.ts` (entry `src/index.ts`) runs in the opencode server. On `session.execution.succeeded` it generates one suggestion for that session turn, stores it, and emits it.
- `src/rpc.ts` is the RPC contract: methods `latest` and `predict`, events `suggestion` and `cleared`.
- `src/tui.ts` is the TUI adapter. `gui/src/init.ts` is the desktop adapter. Both are thin: all decisions live in `src/core/controller.ts`.
- `src/core/` is pure logic (transcript, redaction, prompt, sanitizing, options, model chain, turn gate) and imports no SDK.

## The `/predict` command

`/predict` (TUI and desktop, also in the command palette) asks for a prediction right now. If one is already being generated for the session it only says so. Otherwise it runs the normal model chain over the last completed turn and, if it finds something, **replaces** the current suggestion, so it also works as a retry. When nothing comes back (no model had a suggestion, or the budget ran out) the current suggestion is kept and a short notice says so. Tab accepts as usual; nothing is sent.

## Install

```sh
opencode plugin add <path-or-package>
```

Or list it in `opencode.json(c)` (format from the [opencode plugin docs](https://opencode.ai/docs/build/plugins)):

```jsonc
{
	"plugins": [
		{
			"package": "floow-predictions-ai",
			"options": { "contextTurns": 5 }
		}
	]
}
```

- The server part must be installed on every opencode server whose sessions you use.
- The desktop GUI part is loaded from the local server only. It needs desktop app contract 1.22 and the capability `server-rpc`. The app asks for approval (the dialog lists only "Call server plugin RPC methods"), and you must approve again whenever the plugin changes.
- `opencode plugin add` and the `options` entry format were not run or tested here; the `options` form is taken from the opencode docs linked above.

## Options

Invalid values produce a warning on stderr and fall back to the default. Numbers must be integers and are clamped to the range. Unknown keys are ignored with a warning.

| Option               | Type                           | Default               | Valid range    |
| -------------------- | ------------------------------ | --------------------- | -------------- |
| `enabled`            | boolean                        | `true`                |                |
| `models`             | string[] of `"provider/model"` | See model chain below | 1 to 5 entries |
| `contextTurns`       | integer                        | `2`                   | 1 to 10        |
| `maxContextChars`    | integer                        | `2000`                | 500 to 20000   |
| `maxSuggestionChars` | integer                        | `200`                 | 20 to 500      |
| `timeoutMs`          | integer                        | `5000`                | 1000 to 5000   |
| `debug`              | boolean                        | `false`               |                |

With `enabled: false` no generation happens; the RPC method still answers with an empty suggestion.

`debug: true` logs each model attempt in order (turn, index, model, elapsed milliseconds, outcome, and when available a normalized reason and HTTP status), then the turn outcome. Raw provider errors, transcripts and suggestions are never included.

## Model chain

Default order: `google/gemini-2.5-flash-lite` (`none`), `google/gemini-3-flash-preview` (`minimal`), `openai/gpt-6.1-terra-fast` (`none`), then `claude-agent/haiku` (`low`). An error, timeout or empty answer (including `NONE`) sends the same redacted context to the next model. The first acceptable answer wins.

A model that reports an exhausted quota or usage limit is skipped for one hour; one that reports a plain rate limit (HTTP 429) is skipped for one minute. If every model is cooling down, all are tried. Cooldowns are saved in the plugin's storage, so a restart does not forget them; expired entries are dropped when loaded.

Queueing, context retrieval and all attempts share one `timeoutMs` budget starting at turn completion. A model that is still pending after `timeoutMs` divided by the number of models is not cancelled: the next model starts beside it (at most two at once) and the first acceptable suggestion wins. A model that fails starts the next one immediately. Once the budget expires, no new suggestion is published.

## Security

Sent to the model: the last `contextTurns` user turns and the assistant text after them, text only. Tool output, reasoning, and other message kinds are dropped. Each message is capped (`maxContextChars / (2 * contextTurns)` characters) and passed through secret redaction first. Redacted patterns (`src/core/redact.ts`):

- PEM private key blocks
- JWTs (`eyJ...` with three parts)
- `sk-` API keys
- GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`)
- AWS access key IDs (`AKIA...`)
- Slack tokens (`xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`, `xoxs-`)
- `Bearer` tokens
- values of `password`, `passwd`, `secret`, `token`, `api_key` / `api-key` / `apikey` assignments (`name=value`, `name: value`)

This is pattern matching and will not catch every secret.

Other measures:

- The transcript is wrapped in `<transcript>` tags and the prompt tells the model it is untrusted data. Fence tags inside the transcript are broken so it cannot close the fence.
- The prompt tells the model to agree only to harmless steps (run tests, show a diff) and never to destructive, irreversible, costly, public or credential-related ones. This is a prompt rule, not a guarantee: `bun bench/consent.ts [provider/model[:variant]] [runs]` scores a model on 14 scenarios against the real API, and Tab only inserts text, so nothing is ever sent for you.
- Model output is reduced to one clean line (ANSI, control and bidi characters removed, wrapping quotes and a `User:` prefix removed) and cut at `maxSuggestionChars`.
- Nothing is submitted automatically. Tab only inserts text into the composer.
- Logs go to stderr and contain metadata only, never transcript or suggestion text.

## Limits

- At most one generation in flight per session; a new turn aborts the previous one.
- At most 8 generations in flight per process; the rest wait.
- At most 200 suggestions are cached (least recently used is dropped).

## Known limitations

- In a terminal emulator, Tab with no ghost text did nothing visible (no text inserted, no error) and the ghost was cleared by a session switch, restored on return, and dropped on a server restart. Permission or form prompts shown while a ghost is pending were not observed.
- The local OpenCode service reloads the plugin when its files change. Editing it while the service runs can load a half-updated module and leave the server plugin failed until you run `opencode service restart`.
- The first model call after a service restart can fail with `ModelNotFoundError` while the catalog warms up; the chain simply moves to the next model.
- The ghost text in the TUI is the editor placeholder, so it depends on the host not overwriting it (it is repainted on every frame).
- The process-wide cap of 8 and the one-run-per-session claim live on `globalThis`, but the cap is not shared across duplicate copies of the module that were loaded separately.

## License

MIT, see `LICENSE`.

## Development

```sh
bun install
bun test
bun run check      # tsc, tsc -p gui, biome
bun run bench      # core pipeline latency; fails if p99 >= 1000 us
bun run build:gui  # writes gui/init.js
```

`gui/init.js` is not committed. `prepare` builds it (it runs on install from a path or git, and before publish).
