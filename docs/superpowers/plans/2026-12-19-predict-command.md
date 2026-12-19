# `/predict` command

Small change: approved design, implemented in one pass (no separate review gate; the user said "adelante").

**Goal:** `/predict` in the TUI and the desktop app asks the server for a prediction now, when none is being generated.

**Design (approved, including point 4)**
1. `/predict` calls a new RPC `predict({sessionID})` on the session's server.
2. A session with a generation already queued or running answers `busy`; the client shows a short notice and does nothing else.
3. Otherwise the server runs the normal chain (cooldowns, hedging, `timeoutMs` budget) over the last completed turn.
4. An existing suggestion is **regenerated** (replaced by the new one), so the command also works as a retry. A failed attempt leaves the old suggestion in place.
5. The RPC waits for the result and answers `shown`, `none`, `busy` or `disabled`; the client turns that into a toast.
6. Tab accepts exactly as before; nothing is ever sent.

**Contract**
- `Predictions.methods.predict`: input `{sessionID}`, output `{status: string}` (`shown | none | busy | disabled`).
- `Predictor.predictNow(sessionID): Promise<PredictStatus>`; `TurnGate.busy(sessionID): boolean`.
- `src/core/predict.ts`: `parsePredictStatus(raw)` and `predictNotice(status)` shared by both clients.

**Files:** `src/rpc.ts`, `src/index.ts`, `src/server/predictor.ts`, `src/core/turns.ts`, `src/core/predict.ts`, `src/tui.ts`, `gui/src/init.ts`, tests in `test/predictor.test.ts` and `test/predict.test.ts`, README.

**Found while testing live in the TUI:** a keymap command in the default (base) layer is not listed in the palette or the slash menu. `/predict` is registered in a second layer with `mode: "global"`, like the host's own commands. Verified in a terminal emulator: the slash menu lists it, a regenerated ghost replaces the old one, and with `enabled: false` the toast "Predictions are turned off" appears. The `busy` and `none` notices are covered by unit tests only.

**Review focus (each has a test)**
- A second `/predict` while the first runs answers `busy` and starts no second generation.
- A model answering `NONE` or failing answers `none` and keeps the current suggestion.
- A regenerated suggestion carries a newer turn, so clients replace the old one.
- A disabled plugin answers `disabled` and generates nothing.
- A session from another directory generates nothing.
