# floow-predictions-ai — Design

## Intent

Suggest the next message the user is likely to send in opencode, shown as ghost text in the
composer of the TUI and of the desktop app (GUI), accepted with Tab. Our own plugin replaces
`opencode-predictions`, which kept failing (`no prediction`, timeouts) and is not ours to fix.

Priorities, in order: secure, fast, simple to maintain.

## Goals

- One prediction per finished assistant turn, generated once on the opencode server.
- Ghost text in the TUI and the GUI; Tab inserts it as a draft. Never auto-send.
- Configurable model chain with automatic fallback on error, timeout or empty answer.
- Works with the Mac local server and the cachyos-pc server.

## Non-goals

- Mid-typing autocomplete (completing what the user is writing).
- Our own settings UI; options live in `opencode.json`.
- Calling provider APIs directly; all generation goes through opencode.

## Anti-goals (failure even if it "works")

- A suggestion shown for the wrong session, or a stale one after the user started typing.
- Secrets from the conversation sent to the model or written to logs.
- Two generations per turn (double cost, last one overwrites the first).
- Anything that sends a message without the user pressing Enter.

## Constraints (verified in the viability spike, 2026-12-18)

- opencode plugin = server part (`.`), TUI part (`./tui`), GUI part (`./gui-experimental` → `gui/plugin.toml`).
- Server: `ctx.event.subscribe`, `ctx.session.context`, `ctx.experimental.generate.text`, `ctx.rpc.register` + `registration.events.emit`. Measured: context 1 ms; Gemini Flash Lite 0.74–3.98 s.
- GUI receives RPC events with `Server.OnEvent("rpc.<id>.", { server: "*" })`, paints with `Composer.SetGhostText`. Verified on the desktop app 2.6.4, contract `1.21`.
- The server loads one plugin instance per open project folder and every instance receives every event → must dedupe.
- The GUI re-asks for approval whenever its files change (trust bound to hash).
- GUI toast variants: only `default`, `success`, `error`, `loading` (`info` breaks loading).
- The GUI part loads from the app's local server; for sessions on cachyos-pc the server part must be installed there.
- TS is loaded directly by Bun (spike exported `./src/*.ts`); the GUI entry must be one CommonJS `.js` file.

## Approaches

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Server part generates; TUI/GUI only receive over RPC and paint | One prompt, one model chain, one cost per turn; clients stay thin | **Chosen** |
| B | Each client generates on its own | Duplicated prompt and chain, double cost with TUI + GUI open | Rejected |
| C | Core in Go/Rust as a sidecar process | Extra process and IPC for ~1 ms of CPU work; latency is the model call | Rejected |

## Decisions

- TypeScript strict on Bun, `bun test`, Biome for lint/format, `bun build` for the GUI bundle. Runtime deps: only `@opencode/plugin` and `@opencode/client`.
- Pure core (`src/core/`) with no SDK imports; SDK touched only by three thin adapters (server, TUI, GUI).
- Security: transcript = user/assistant text parts only (no tool output), secrets redacted before the prompt, transcript fenced as untrusted data, model output sanitized (control chars, ANSI, bidi overrides, single line, length cap), GUI capability `server-rpc` only, no content in logs.
- Speed: generation starts on `session.execution.succeeded`, small prompt (last 3 turns, ≤ 4000 chars), per-attempt timeout 8 s, in-flight request aborted when a new turn starts, one generation per turn across instances.
- Default chain: `google/gemini-3.5-flash-lite`, then `claude-agent/haiku`.

## Left to the builder

Exact SDK field names (event payloads, session directory, routed session in the GUI, TUI editor
handle) — read from the `@opencode/plugin` types and docs, isolated in the adapters.
