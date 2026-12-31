import type { co } from "jazz-tools"
import { createSpaceDocument, Space, type UserAccount } from "@/schema"

export {
	DocumentToolError,
	resolveSpace,
	appendText,
	replaceText,
	searchDocuments,
	loadDocuments,
	createSpaceScopedDoc,
}

class DocumentToolError extends Error {}

function resolveSpace<T extends { $jazz: { id: string }; name: string }>(
	spaces: T[],
	reference: string,
) {
	let key = reference.trim()
	let byId = spaces.find(space => space.$jazz.id === key)
	if (byId) return byId
	if (key.startsWith("co_z")) throw new DocumentToolError("Space not found")
	let matches = spaces.filter(
		space => space.name.trim().toLowerCase() === key.toLowerCase(),
	)
	if (!key || !matches.length) throw new DocumentToolError("Space not found")
	if (matches.length > 1) {
		let ids = matches.map(space => space.$jazz.id)
		throw new DocumentToolError(
			`Ambiguous space name. Use an ID: ${ids.join(", ")}`,
		)
	}
	return matches[0]
}

async function createSpaceScopedDoc(
	account: co.loaded<typeof UserAccount>,
	spaceId: string,
	content: string,
) {
	let space = await Space.load(spaceId, {
		loadAs: account,
		resolve: { documents: true },
	})
	if (!space.$isLoaded) throw new DocumentToolError("Space is unavailable")
	let role = space.$jazz.owner.getRoleOf(account.$jazz.id)
	if (role !== "admin" && role !== "manager" && role !== "writer")
		throw new DocumentToolError("You do not have write access")
	let doc = createSpaceDocument(space.$jazz.owner, spaceId, content, account)
	space.documents.$jazz.push(doc)
	return doc
}

function appendText(current: string, text: string) {
	if (!text) throw new DocumentToolError("Provide text to append.")
	if (!current || current.endsWith("\n") || /^\r?\n/.test(text))
		return current + text
	return current + (current.includes("\r\n") ? "\r\n" : "\n") + text
}

function replaceText(current: string, oldText: string, newText: string) {
	if (!oldText) throw new DocumentToolError("Provide text to replace.")
	let index = current.indexOf(oldText)
	if (index < 0) throw new DocumentToolError("Text not found.")
	if (current.indexOf(oldText, index + 1) >= 0)
		throw new DocumentToolError(
			"Text occurs more than once. Include more context.",
		)
	return (
		current.slice(0, index) + newText + current.slice(index + oldText.length)
	)
}

async function loadDocuments(account: co.loaded<typeof UserAccount>) {
	let loaded = await account.$jazz.ensureLoaded({
		resolve: {
			root: {
				documents: { $each: { $onError: "catch" } },
				spaces: {
					$each: {
						documents: { $each: { $onError: "catch" } },
						$onError: "catch",
					},
				},
			},
		},
	})
	return [
		...loaded.root.documents.values(),
		...(loaded.root.spaces ?? []).flatMap(space =>
			space?.$isLoaded ? [...space.documents.values()] : [],
		),
	]
}

async function searchDocuments(
	account: co.loaded<typeof UserAccount>,
	query: string,
) {
	let needle = query.trim().toLowerCase()
	if (!needle || /[\r\n]/.test(needle))
		throw new DocumentToolError("Provide a single line of search text.")
	let documents = await loadDocuments(account)
	let seen = new Set<string>()
	let results = []
	for (let doc of documents) {
		if (!doc?.$isLoaded || doc.deletedAt || seen.has(doc.$jazz.id)) continue
		seen.add(doc.$jazz.id)
		let { content } = await doc.$jazz.ensureLoaded({
			resolve: { content: true },
		})
		let lines = content.toString().split(/\r?\n/)
		let line = lines.findIndex(value => value.toLowerCase().includes(needle))
		if (line < 0) continue
		let start = Math.max(0, lines[line].toLowerCase().indexOf(needle) - 80)
		results.push({
			docId: doc.$jazz.id,
			title: doc.title ?? "Untitled",
			line: line + 1,
			text: lines[line].slice(start, start + 240),
		})
		if (results.length === 20) break
	}
	return results
}
