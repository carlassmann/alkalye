import { parseFrontmatter } from "@/app/features/editor/lib/frontmatter"

export { appendDocumentContent, patchDocumentContent }

export type { DocumentEdit }

type DocumentEdit = (
	current: string,
) => EditError | (EditSuccess & { replacements?: number })
type EditError = { ok: false; error: string }
type EditSuccess = { ok: true; content: string }

function appendDocumentContent(
	current: string,
	text: string,
	options: { heading?: string } = {},
): EditSuccess | EditError {
	let offset = current.length
	if (options.heading !== undefined) {
		let target = options.heading.trim().toLowerCase()
		let level = 0
		for (let heading of headings(current)) {
			if (heading.title.toLowerCase() === target) {
				if (level)
					return {
						ok: false,
						error: "Heading is ambiguous. It occurs more than once.",
					}
				level = heading.level
			} else if (level && heading.level <= level && offset === current.length) {
				offset = heading.offset
			}
		}
		if (!level) return { ok: false, error: "Heading not found." }
	}
	let newline = current.includes("\r\n") ? "\r\n" : "\n"
	let before = current.slice(0, offset)
	let after = current.slice(offset)
	function join(left: string, right: string) {
		if (!left || !right || left.endsWith("\n") || /^\r?\n/.test(right))
			return left + right
		return left + newline + right
	}
	return { ok: true, content: join(join(before, text), after) }
}

function patchDocumentContent(
	current: string,
	patch: { oldText: string; newText: string; replaceAll?: boolean },
): (EditSuccess & { replacements: number }) | EditError {
	let { oldText, newText, replaceAll } = patch
	if (!oldText) return { ok: false, error: "oldText must not be empty." }
	let first = current.indexOf(oldText)
	if (first < 0) return { ok: false, error: "oldText not found." }
	if (!replaceAll && current.indexOf(oldText, first + 1) >= 0)
		return {
			ok: false,
			error:
				"oldText occurs more than once. Provide more context or use replaceAll.",
		}
	let parts = current.split(oldText)
	return {
		ok: true,
		content: parts.join(newText),
		replacements: parts.length - 1,
	}
}

function* headings(content: string) {
	let fence = ""
	let { body } = parseFrontmatter(content)
	let offset = content.length - body.length
	for (let line of body.split("\n")) {
		let start = offset
		offset += line.length + 1
		let marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
		if (fence) {
			if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = ""
			continue
		}
		if (marker) {
			fence = marker[1]
			continue
		}
		let match = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)/.exec(line)
		if (match)
			yield {
				level: match[1].length,
				title: match[2].replace(/[ \t]+#+[ \t]*$/, "").trim(),
				offset: start,
			}
	}
}
