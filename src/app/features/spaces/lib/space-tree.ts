import type { co } from "jazz-tools"
import type { Document, UserAccount } from "@/schema"
import { getPath } from "@/app/features/editor/lib/frontmatter"
import { summarizeFolderTree } from "./space-lookup"

export { loadSpaceTrees }

async function loadSpaceTrees(
	account: co.loaded<typeof UserAccount>,
	filter?: string,
) {
	let { root } = await account.$jazz.ensureLoaded({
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
	let spaces = (root.spaces ?? []).flatMap(space =>
		space?.$isLoaded ? [space] : [],
	)
	let sharedSpaceIds = new Set(spaces.map(space => space.$jazz.id))
	let sharedDocumentIds = new Set<string>()
	let selected = []
	for (let space of spaces) {
		let docs = space.documents.flatMap(doc =>
			doc?.$isLoaded && !doc.deletedAt ? [doc] : [],
		)
		for (let doc of docs) sharedDocumentIds.add(doc.$jazz.id)
		if (filter === undefined || filter === space.$jazz.id)
			selected.push({ space, docs })
	}
	let personal
	if (filter === undefined || filter === "personal") {
		let docs = root.documents.flatMap(doc => {
			if (!doc?.$isLoaded || doc.deletedAt) return []
			if (doc.spaceId && sharedSpaceIds.has(doc.spaceId)) return []
			return sharedDocumentIds.has(doc.$jazz.id) ? [] : [doc]
		})
		personal = await folderTree(docs)
	}
	return {
		personal,
		spaces: await Promise.all(
			selected.map(async ({ space, docs }) => ({
				spaceId: space.$jazz.id,
				name: space.name,
				role: space.$jazz.owner.getRoleOf(account.$jazz.id) ?? null,
				...(await folderTree(docs)),
			})),
		),
	}
}

async function folderTree(docs: co.loaded<typeof Document>[]) {
	let missing = docs.filter(doc => doc.metadataUpdatedAt === undefined)
	if (!missing.length) return summarizeFolderTree(docs)
	let cached = docs.filter(doc => doc.metadataUpdatedAt !== undefined)
	let paths = await Promise.all(
		missing.map(async doc => {
			let loaded = await doc.$jazz.ensureLoaded({ resolve: { content: true } })
			return { path: getPath(loaded.content.toString()) ?? undefined }
		}),
	)
	return summarizeFolderTree([...cached, ...paths])
}
