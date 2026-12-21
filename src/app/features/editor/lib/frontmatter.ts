import { EditorState } from "@codemirror/state"

export {
	findFrontmatterBlock,
	getPath,
	getTags,
	parseFrontmatter,
	getFrontmatterRange,
	togglePinned,
	addTag,
	getBacklinks,
	getBacklinksWithRange,
	setBacklinks,
	addBacklink,
	removeBacklink,
	setTheme,
	setPreset,
	setSyntaxTheme,
	setFrontmatterField,
	getFrontmatterInsertion,
	getFrontmatterFieldValueRange,
}

export type { Frontmatter }

interface Frontmatter {
	title?: string
	pinned?: boolean
	tags?: string | string[]
	path?: string
	[key: string]: string | string[] | boolean | undefined
}

type FrontmatterBlock = {
	yaml: string
	yamlStart: number
	end: number
	newline: string
	closingNewline: string
}

type FrontmatterInsertion = { position: number; indentation: string }
type FrontmatterFieldValueRange = { from: number; to: number }

function parseFrontmatter(content: string): {
	frontmatter: Frontmatter | null
	body: string
} {
	let block = findFrontmatterBlock(content)
	if (!block) return { frontmatter: null, body: content }

	let body = content.slice(block.end)
	let frontmatter: Frontmatter = {}
	let foundField = false
	let rootIndent = getFrontmatterRootIndent(block.yaml)

	let lines = block.yaml.split(/\r?\n/)
	for (let index = 0; index < lines.length; index++) {
		let line = lines[index]
		let colonIdx = line.indexOf(":")
		if (colonIdx === -1) continue
		let rawKey = line.slice(0, colonIdx)
		let key = rawKey.trim()
		let indentation = rawKey.slice(0, rawKey.length - rawKey.trimStart().length)
		if (!key || indentation !== rootIndent) continue
		foundField = true
		let value = line.slice(colonIdx + 1).trim()
		if (key === "tags") {
			let end = getSequenceEnd(lines, index)
			if (end > index || value.startsWith("[")) {
				let source =
					end > index ? lines.slice(index + 1, end + 1).join("\n") : value
				frontmatter.tags = parseTagSequence(source) ?? value
				index = end
				continue
			}
		}
		if (value.startsWith('"') && value.endsWith('"')) {
			value = value.slice(1, -1)
		} else if (value.startsWith("'") && value.endsWith("'")) {
			value = value.slice(1, -1)
		}
		if (key === "tags") {
			frontmatter.tags = value
		} else if (value === "true") {
			frontmatter[key] = true
		} else if (value === "false") {
			frontmatter[key] = false
		} else {
			frontmatter[key] = value
		}
	}
	if (!foundField && block.yaml.trim()) {
		return { frontmatter: null, body: content }
	}

	return { frontmatter, body }
}

function togglePinned(content: string): string {
	let { frontmatter } = parseFrontmatter(content)
	let isPinned = frontmatter?.pinned === true
	return setFrontmatterField(content, "pinned", isPinned ? null : "true")
}

function getTags(content: string): string[] {
	let { frontmatter } = parseFrontmatter(content)
	if (!frontmatter?.tags) return []
	let tags = frontmatter.tags
	return (Array.isArray(tags) ? tags : tags.split(","))
		.map(t => t.trim())
		.filter(Boolean)
}

function getPath(content: string): string | null {
	let { frontmatter } = parseFrontmatter(content)
	if (!frontmatter?.path || typeof frontmatter.path !== "string") return null
	let path = frontmatter.path.trim()
	if (!path) return null
	return path.replace(/^\/+|\/+$/g, "") || null
}

function addTag(content: string, tag: string): string {
	let existingTags = getTags(content)

	if (existingTags.includes(tag)) return content

	let tags = [...existingTags, tag]
	let newTags = tags.some(item => item.includes(","))
		? JSON.stringify(tags)
		: tags.join(", ")

	return setFrontmatterField(content, "tags", newTags)
}

function getBacklinks(content: string): string[] {
	let { frontmatter } = parseFrontmatter(content)
	if (!frontmatter?.backlinks || typeof frontmatter.backlinks !== "string")
		return []
	return frontmatter.backlinks
		.split(",")
		.map(id => id.trim())
		.filter(Boolean)
}

type BacklinksWithRange = {
	ids: string[]
	lineFrom: number
	lineTo: number
	valueFrom: number
	valueTo: number
}

function getBacklinksWithRange(content: string): BacklinksWithRange | null {
	let block = findFrontmatterBlock(content)
	if (!block) return null

	let lines = block.yaml ? block.yaml.split(/\r?\n/) : []
	let offset = block.yamlStart

	for (let line of lines) {
		let backlinkMatch = line.match(/^backlinks:\s*(.*)$/)
		if (backlinkMatch) {
			let ids = backlinkMatch[1]
				.split(",")
				.map(id => id.trim())
				.filter(Boolean)
			let lineFrom = offset
			let lineTo = offset + line.length
			let valueFrom = offset + line.indexOf(":") + 1
			// Skip leading whitespace after colon
			let valueStartOffset = backlinkMatch[0].indexOf(backlinkMatch[1])
			valueFrom = offset + valueStartOffset
			let valueTo = lineTo
			return { ids, lineFrom, lineTo, valueFrom, valueTo }
		}
		offset += line.length + 1
	}

	return null
}

function setBacklinks(content: string, ids: string[]): string {
	let newBacklinks = ids.filter(Boolean).join(", ")
	return setFrontmatterField(content, "backlinks", newBacklinks || null)
}

function addBacklink(content: string, id: string): string {
	let existing = getBacklinks(content)
	if (existing.includes(id)) return content
	return setBacklinks(content, [...existing, id])
}

function removeBacklink(content: string, id: string): string {
	let existing = getBacklinks(content)
	if (!existing.includes(id)) return content
	return setBacklinks(
		content,
		existing.filter(x => x !== id),
	)
}

function setTheme(content: string, themeName: string | null): string {
	let result = setFrontmatterField(content, "theme", themeName)
	return themeName ? result : setPreset(result, null)
}

function setPreset(content: string, presetName: string | null): string {
	return setFrontmatterField(content, "preset", presetName)
}

function setSyntaxTheme(content: string, familyId: string | null): string {
	return setFrontmatterField(content, "syntax-theme", familyId)
}

function getFrontmatterRange(
	state: EditorState,
): { from: number; to: number } | null {
	let doc = state.doc
	let firstLine = doc.line(1)

	if (!/^---[ \t]*$/.test(firstLine.text)) return null

	for (let i = 2; i <= doc.lines; i++) {
		let line = doc.line(i)
		if (/^---[ \t]*$/.test(line.text)) {
			return { from: firstLine.to, to: line.to }
		}
	}
	return null
}

function getFrontmatterInsertion(content: string): FrontmatterInsertion | null {
	let block = findFrontmatterBlock(content)
	if (!block) return null
	return {
		position: block.yamlStart,
		indentation: getFrontmatterRootIndent(block.yaml) ?? "",
	}
}

function getFrontmatterFieldValueRange(
	content: string,
	key: string,
): FrontmatterFieldValueRange | null {
	let block = findFrontmatterBlock(content)
	if (!block) return null
	let rootIndent = getFrontmatterRootIndent(block.yaml) ?? ""
	let offset = block.yamlStart
	let lines = block.yaml.split(/\r?\n/)
	for (let [index, line] of lines.entries()) {
		let colonIndex = line.indexOf(":")
		let rawKey = colonIndex < 0 ? "" : line.slice(0, colonIndex)
		if (rawKey === `${rootIndent}${key}`) {
			let valueStart = colonIndex + 1
			while (line[valueStart] === " " || line[valueStart] === "\t") valueStart++
			let end = getSequenceEnd(lines, index)
			let length = lines.slice(index, end + 1).join(block.newline).length
			return { from: offset + valueStart, to: offset + length }
		}
		offset += line.length + block.newline.length
	}
	return null
}

// Helpers

function setFrontmatterField(
	content: string,
	key: string,
	value: string | null,
): string {
	let { frontmatter } = parseFrontmatter(content)

	if (!frontmatter) {
		if (!value) return content
		return `---\n${key}: ${value}\n---\n\n${content}`
	}

	let block = findFrontmatterBlock(content)
	if (!block) return content

	let lines = block.yaml ? block.yaml.split(/\r?\n/) : []
	let rootIndent = getFrontmatterRootIndent(block.yaml) ?? ""
	let fieldIndexes: number[] = []
	for (let index = 0; index < lines.length; index++) {
		let line = lines[index] ?? ""
		let colonIndex = line.indexOf(":")
		if (colonIndex < 0) continue
		let rawKey = line.slice(0, colonIndex)
		let indentation = rawKey.slice(0, rawKey.length - rawKey.trimStart().length)
		if (indentation !== rootIndent || rawKey.trim() !== key) continue
		fieldIndexes.push(index)
	}

	if (fieldIndexes.length === 0) {
		if (!value) return content
		lines.unshift(`${rootIndent}${key}: ${value}`)
	} else {
		let fieldIndex = fieldIndexes[fieldIndexes.length - 1] ?? 0
		for (let index of fieldIndexes.reverse()) {
			let count = getSequenceEnd(lines, index) - index + 1
			if (value && index === fieldIndex) {
				lines.splice(index, count, `${rootIndent}${key}: ${value}`)
			} else {
				lines.splice(index, count)
			}
		}
	}

	let remainingFields = lines.some(line => line.trim())
	let body = content.slice(block.end)
	if (!remainingFields) return body.replace(/^\r?\n/, "")
	return `---${block.newline}${lines.join(block.newline)}${block.newline}---${block.closingNewline}${body}`
}

function findFrontmatterBlock(content: string): FrontmatterBlock | null {
	let opening = content.match(/^---[ \t]*(\r?\n)/)
	if (!opening) return null

	let closingPattern = /^---[ \t]*(\r?\n|$)/gm
	closingPattern.lastIndex = opening[0].length
	let closing = closingPattern.exec(content)
	if (!closing) return null

	let yamlStart = opening[0].length
	let yaml = content.slice(yamlStart, closing.index).replace(/\r?\n$/, "")
	return {
		yaml,
		yamlStart,
		end: closing.index + closing[0].length,
		newline: opening[1],
		closingNewline: closing[1],
	}
}

function getSequenceEnd(lines: string[], index: number) {
	if (!/^[^:]+:\s*(?:#.*)?$/.test(lines[index])) return index
	let end = index
	for (let i = index + 1; i < lines.length; i++) {
		let line = lines[i].trimStart()
		if (!line || line.startsWith("#")) continue
		if (!/^-(?:\s|$)/.test(line)) break
		end = i
	}
	return end
}

function parseTagSequence(source: string): string[] | null {
	let trimmed = source.trim()
	if (trimmed.startsWith("[")) return parseFlowTagSequence(trimmed)
	return parseBlockTagSequence(source)
}

function parseFlowTagSequence(source: string): string[] | null {
	let tags: string[] = []
	let index = 1
	while (index < source.length) {
		while (index < source.length && /[ \t]/.test(source[index])) index++
		if (source[index] === "]") {
			let trailing = source.slice(index + 1).trim()
			return !trailing || trailing.startsWith("#") ? tags : null
		}
		if (source[index] === '"' || source[index] === "'") {
			let parsed = readQuotedScalar(source, index)
			if (!parsed) return null
			tags.push(parsed.value)
			index = parsed.nextIndex
			while (index < source.length && /[ \t]/.test(source[index])) index++
			if (source[index] === ",") {
				index++
				continue
			}
			if (source[index] === "]") continue
			return null
		}
		let start = index
		while (
			index < source.length &&
			source[index] !== "," &&
			source[index] !== "]"
		) {
			if (source[index] === "[" || source[index] === "{") return null
			index++
		}
		if (index >= source.length) return null
		let raw = source.slice(start, index).trim()
		if (raw) tags.push(raw)
		if (source[index] === ",") index++
	}
	return null
}

function parseBlockTagSequence(source: string): string[] | null {
	let tags: string[] = []
	for (let rawLine of source.split(/\r?\n/)) {
		let line = rawLine.trimStart()
		if (!line || line.startsWith("#")) continue
		if (!/^-(?:\s|$)/.test(line)) return null
		let value = line.slice(1).trim()
		if (!value) continue
		if (value.startsWith('"') || value.startsWith("'")) {
			let parsed = readQuotedScalar(value, 0)
			if (!parsed) return null
			let trailing = value.slice(parsed.nextIndex).trim()
			if (trailing && !trailing.startsWith("#")) return null
			tags.push(parsed.value)
			continue
		}
		let cleaned = value.replace(/[ \t]+#.*$/, "").trim()
		if (cleaned) tags.push(cleaned)
	}
	return tags
}

function readQuotedScalar(
	source: string,
	start: number,
): { value: string; nextIndex: number } | null {
	let quote = source[start]
	let value = ""
	for (let index = start + 1; index < source.length; index++) {
		let char = source[index]
		if (quote === "'" && char === "'") {
			if (source[index + 1] === "'") {
				value += "'"
				index++
				continue
			}
			return { value, nextIndex: index + 1 }
		}
		if (quote === '"' && char === "\\") {
			let next = source[index + 1]
			if (next === undefined) return null
			if (next === "n") value += "\n"
			else if (next === "t") value += "\t"
			else value += next
			index++
			continue
		}
		if (char === quote) return { value, nextIndex: index + 1 }
		value += char
	}
	return null
}

function getFrontmatterRootIndent(yaml: string): string | null {
	let rootIndent: string | null = null
	for (let line of yaml.split(/\r?\n/)) {
		let colonIndex = line.indexOf(":")
		if (colonIndex < 0) continue
		let rawKey = line.slice(0, colonIndex)
		if (!rawKey.trim()) continue
		let indentation = rawKey.slice(0, rawKey.length - rawKey.trimStart().length)
		if (rootIndent === null || indentation.length < rootIndent.length) {
			rootIndent = indentation
		}
	}
	return rootIndent
}
