import { extractDocumentMetadata } from "./metadata"

export {
	searchDocuments,
	searchableDocument,
	searchableCachedDocument,
	matchesDocumentFilters,
}
export type { DocumentSearchOptions, SearchDocument }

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
	let limit = Math.max(1, Math.min(100, options.limit ?? 20))
	let ranked = docs.flatMap(doc => {
		if (!matchesDocumentFilters(doc, options)) return []
		let path = normalizePath(doc.path)
		let tags = doc.tags.map(value => value.toLowerCase())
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

function matchesDocumentFilters(
	document: {
		spaceId?: string
		path: string | null
		tags: string[]
	},
	options: Pick<DocumentSearchOptions, "spaceId" | "pathPrefix" | "tag">,
) {
	if (
		options.spaceId !== undefined &&
		(document.spaceId ?? null) !== options.spaceId
	)
		return false
	let prefix = normalizePath(options.pathPrefix)
	let path = normalizePath(document.path)
	if (prefix && path !== prefix && !path?.startsWith(`${prefix}/`)) return false
	let tag = options.tag?.trim().toLowerCase()
	let tags = document.tags.map(value => value.toLowerCase())
	if (tag && !tags.includes(tag)) return false
	return true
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

function searchableCachedDocument(
	document: {
		$jazz: { id: string }
		title?: string
		path?: string
		tags?: string[]
		updatedAt: Date
	},
	spaceId?: string,
	spaceName?: string,
): SearchDocument {
	return {
		documentId: document.$jazz.id,
		spaceId,
		spaceName,
		title: document.title ?? "Untitled",
		path: document.path ?? null,
		tags: document.tags ?? [],
		content: "",
		updatedAt: document.updatedAt.toISOString(),
	}
}

function normalizePath(path: string | null | undefined) {
	return path
		?.trim()
		.replace(/^\/+|\/+$/g, "")
		.toLowerCase()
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
