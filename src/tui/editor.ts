import type { EditorLike } from "./placeholder"

// opencode bundles its own @opentui/core, so `instanceof` never matches: recognise the prompt's
// multi-line textarea by shape. Runs every frame: presence checks only, no text getter is read
// (they are native calls that allocate, and may throw on a destroyed editor, so `isDestroyed` is first).
// The single-line input used by dialogs has `maxLength`.
export function isPromptEditor(x: unknown): x is EditorLike {
	if (typeof x !== "object" || x === null) return false
	if ("isDestroyed" in x && x.isDestroyed === true) return false
	if (!("plainText" in x) || !("placeholder" in x)) return false
	if (!("insertText" in x) || typeof x.insertText !== "function") return false
	return !("maxLength" in x)
}
