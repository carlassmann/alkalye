export { resolveSpaceByRef, formatAmbiguousSpace, summarizeFolderTree }

type SpaceMatch = { spaceId: string; name: string }
type SpaceResolution<T> =
	| { status: "found"; space: T }
	| { status: "not_found" }
	| { status: "ambiguous"; matches: SpaceMatch[] }

function resolveSpaceByRef<T extends { $jazz: { id: string }; name: string }>(
	spaces: readonly T[],
	ref: string,
): SpaceResolution<T> {
	let space = spaces.find(space => space.$jazz.id === ref)
	if (space) return { status: "found", space }
	let name = ref.trim().toLowerCase()
	let matches = spaces.filter(space => space.name.trim().toLowerCase() === name)
	if (!matches.length) return { status: "not_found" }
	if (matches.length === 1) return { status: "found", space: matches[0] }
	return {
		status: "ambiguous",
		matches: matches.map(space => ({
			spaceId: space.$jazz.id,
			name: space.name,
		})),
	}
}

function formatAmbiguousSpace(matches: SpaceMatch[]) {
	let choices = matches.map(
		({ name, spaceId }) => `${JSON.stringify(name)} (${spaceId})`,
	)
	return `Ambiguous space name. Use a space ID from these matches: ${choices.join(", ")}`
}

function summarizeFolderTree(docs: readonly { path?: string }[]) {
	let counts = new Map<string, number>()
	let rootDocuments = 0
	for (let doc of docs) {
		let path = doc.path?.trim().replace(/^\/+|\/+$/g, "")
		if (!path) rootDocuments++
		else counts.set(path, (counts.get(path) ?? 0) + 1)
	}
	let folders = Array.from(counts, ([path, documents]) => ({
		path,
		documents,
	})).sort((left, right) => left.path.localeCompare(right.path))
	return { documents: docs.length, rootDocuments, folders }
}
