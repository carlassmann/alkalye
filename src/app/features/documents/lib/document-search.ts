import { extractDocumentMetadata } from "./metadata"

export { searchDocuments, searchableDocument }
export type { DocumentSearchOptions }

type SearchDocument = {
	documentId: string
	spaceId?: string
	spaceName?: string
	title: string
	path: string | null
	tags: string[]
	content: string
	updatedAt: string
}

type DocumentSearchOptions = {
	query?: string
	spaceId?: string | null
	pathPrefix?: string
	tag?: string
	limit?: number
}

function searchDocuments(
	docs: SearchDocument[],
	options: DocumentSearchOptions,
) {
	let terms = [
		...new Set(options.query?.toLowerCase().split(/\s+/).filter(Boolean)),
	]
	let prefix = options.pathPrefix
		?.trim()
		.replace(/^\/+|\/+$/g, "")
		.toLowerCase()
	let tag = options.tag?.trim().toLowerCase()
	let limit = Math.max(1, Math.min(100, options.limit ?? 20))
	let ranked = docs.flatMap(doc => {
		if (
			options.spaceId !== undefined &&
			(doc.spaceId ?? null) !== options.spaceId
		)
			return []
		let path = doc.path?.replace(/^\/+|\/+$/g, "").toLowerCase()
		if (prefix && path !== prefix && !path?.startsWith(`${prefix}/`)) return []
		let tags = doc.tags.map(value => value.toLowerCase())
		if (tag && !tags.includes(tag)) return []
		let title = doc.title.toLowerCase()
		let content = terms.length ? doc.content.toLowerCase() : ""
		let score = 0
		for (let term of terms) {
			if (title.includes(term)) score += 4
			else if (tags.some(value => value.includes(term)) || path?.includes(term))
				score += 2
			else if (content.includes(term)) score++
			else return []
		}
		return [{ doc, score }]
	})
	ranked.sort(
		(a, b) =>
			b.score - a.score || b.doc.updatedAt.localeCompare(a.doc.updatedAt),
	)
	return ranked
		.slice(0, limit)
		.map(({ doc: { content, ...summary }, score }) => ({
			...summary,
			score,
			matches: matchingLines(content, terms),
		}))
}

function searchableDocument(
	document: {
		$jazz: { id: string }
		content: { toString(): string }
		updatedAt: Date
	},
	spaceId?: string,
	spaceName?: string,
): SearchDocument {
	let content = document.content.toString()
	let { title, path, tags } = extractDocumentMetadata(content)
	return {
		documentId: document.$jazz.id,
		spaceId,
		spaceName,
		title,
		path: path ?? null,
		tags,
		content,
		updatedAt: document.updatedAt.toISOString(),
	}
}

function matchingLines(content: string, terms: string[]) {
	let matches: { line: number; snippet: string }[] = []
	if (!terms.length) return matches
	for (let [index, line] of content.split("\n").entries()) {
		let lower = line.toLowerCase()
		let first = Infinity
		for (let term of terms) {
			let position = lower.indexOf(term)
			if (position >= 0) first = Math.min(first, position)
		}
		if (first === Infinity) continue
		let start = Math.max(0, Math.min(first - 60, line.length - 160))
		matches.push({
			line: index + 1,
			snippet: line.slice(start, start + 160).trim(),
		})
		if (matches.length === 3) break
	}
	return matches
}
