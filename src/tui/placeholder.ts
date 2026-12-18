export interface EditorLike {
	placeholder: string | null
	plainText: string
	insertText(text: string): void
}

// C0, DEL and C1 controls become spaces: a terminal must never receive them from a suggestion.
function printable(text: string): string {
	let out = ""
	let from = 0
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i)
		if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) {
			out += `${text.slice(from, i)} `
			from = i + 1
		}
	}
	return (from === 0 ? text : out + text.slice(from)).trim()
}

// Writes the ghost into the host's placeholder. Ownership is decided by string equality with what
// was written last, so a value the host sets meanwhile is never overwritten or "restored" over.
// Each call is O(1) and allocates nothing unless the ghost changed.
export function createPlaceholderPainter(acceptLabel: string) {
	let original: string | null = null
	let written: string | undefined // the exact placeholder we last wrote
	let seen: string | undefined // last ghost input
	let desired: string | undefined // `seen` rendered, undefined when nothing printable

	function restore(editor: EditorLike) {
		if (written === undefined) return
		if (editor.placeholder === written) editor.placeholder = original
		written = undefined
	}

	return {
		paint(editor: EditorLike, ghost: string | undefined) {
			if (ghost !== seen) {
				seen = ghost
				const t = ghost === undefined ? "" : printable(ghost)
				desired = t === "" ? undefined : ` [${acceptLabel}] ${t}`
			}
			if (desired === undefined) return restore(editor)
			if (editor.placeholder === desired) return
			// The host replaced or never had our text: its value is the one to give back.
			if (written === undefined || editor.placeholder !== written)
				original = editor.placeholder
			editor.placeholder = desired
			written = desired
		},
		restore,
	}
}
