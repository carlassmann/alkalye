import { extractDocumentMetadata } from "@/app/features/documents/lib/metadata"

export { readDocumentSummary, matchesDocument }

function readDocumentSummary(content: string) {
	let { title, path, tags, pinned } = extractDocumentMetadata(content)
	return { title, path: path ?? null, tags, pinned }
}

function matchesDocument(
	document: { path: string | null; tags: string[] },
	filter: { path?: string; tag?: string },
) {
	let path = filter.path?.trim().replace(/^\/+|\/+$/g, "")
	let tag = filter.tag?.trim().toLowerCase()
	if (
		path &&
		document.path !== path &&
		!document.path?.startsWith(`${path}/`)
	) {
		return false
	}
	return !tag || document.tags.some(value => value.toLowerCase() === tag)
}
