import { beforeEach, describe, expect, test } from "vitest"
import type { InstanceOfSchema } from "jazz-tools"
import { createJazzTestAccount, setupJazzTestSync } from "jazz-tools/testing"
import { createPersonalDocument } from "@/app/features/documents"
import {
	applyContentDiffWithCommentAnchors,
	createCommentThread,
	getCommentRange,
} from "@/app/features/comments"
import {
	getContentAtEdit,
	getEditHistory,
} from "@/app/features/time-machine/lib/time-machine"
import { createSpace, Document, UserAccount } from "@/schema"
import {
	compactCliDocument,
	createSpaceScopedDoc,
	listDocs,
	resolveSpaceName,
	replaceCliDocumentContent,
	summarizeDoc,
} from "@/cli/runtime"

describe("CLI document loading", () => {
	let account: InstanceOfSchema<typeof UserAccount>

	beforeEach(async () => {
		await setupJazzTestSync()
		account = await createJazzTestAccount({
			isCurrentActiveAccount: true,
			AccountSchema: UserAccount,
		})
	})

	test("summarizes documents from metadata", async () => {
		let doc = await createPersonalDocument(
			account,
			"---\npath: /work/notes/\ntags: Draft, Team\npinned: true\n---\n# Fast title",
		)
		expect(summarizeDoc(doc)).toMatchObject({
			title: "Fast title",
			path: "work/notes",
			tags: ["Draft", "Team"],
			pinned: true,
			spaceName: null,
		})
		let cached = {
			$jazz: doc.$jazz,
			createdAt: doc.createdAt,
			updatedAt: doc.updatedAt,
			title: doc.title,
		}
		expect(summarizeDoc(cached)).toMatchObject({
			path: null,
			tags: [],
			pinned: false,
		})
		expect(
			summarizeDoc({ ...cached, path: "work", tags: ["Draft"], pinned: true }),
		).toMatchObject({ path: "work", tags: ["Draft"], pinned: true })
	})

	test("filters folders by segment and matches whole tags across scopes", async () => {
		let root = await account.$jazz.ensureLoaded({
			resolve: { root: { spaces: true } },
		})
		let space = createSpace("Team", root.root)
		let loaded = await account.$jazz.ensureLoaded({
			resolve: {
				profile: true,
				root: {
					documents: true,
					inactiveDocuments: true,
					spaces: { $each: { $onError: "catch", documents: true } },
				},
			},
		})
		let exact = await createPersonalDocument(
			account,
			"---\npath: work\ntags: Drafting\n---\n# Exact",
		)
		await createPersonalDocument(
			account,
			"---\npath: workshop\ntags: Draft\n---\n# Other",
		)
		let nested = await createSpaceScopedDoc(
			loaded,
			space.$jazz.id,
			"---\npath: work/notes\ntags: Team, Draft\n---\n# Nested",
		)
		let docs = await listDocs(loaded, "all", false, 1000, { path: "/work/" })
		expect(docs.map(doc => doc.docId).sort()).toEqual(
			[exact.$jazz.id, nested.$jazz.id].sort(),
		)
		let drafts = await listDocs(loaded, "all", false, 1000, {
			path: "work",
			tag: "dRaFt",
		})
		expect(drafts).toMatchObject([
			{ docId: nested.$jazz.id, spaceName: "Team", path: "work/notes" },
		])
		expect(await resolveSpaceName(account, space.$jazz.id)).toBe("Team")
		expect(await resolveSpaceName(account, "missing")).toBeNull()
	})

	test("compacts content written through the CLI", async () => {
		let doc = await createPersonalDocument(account, "Version 1")
		let loaded = await doc.$jazz.ensureLoaded({
			resolve: { content: true, comments: { $each: { replies: true } } },
		})
		applyContentDiffWithCommentAnchors(loaded, "Version 2")
		applyContentDiffWithCommentAnchors(loaded, "Version 3")

		expect(await compactCliDocument(loaded, 1)).toBe(true)
		expect(loaded.content.toString()).toBe("Version 3")
		expect(loaded.archivedContent).toHaveLength(1)
	})

	test("replaces large document content without oversized transactions", async () => {
		let quote = "comment target"
		let original = `${"a".repeat(25_000)}${quote}${"a".repeat(25_000)}`
		let replacement = "b".repeat(50_000)
		let doc = await createPersonalDocument(account, original)
		let loaded = await doc.$jazz.ensureLoaded({
			resolve: { content: true, comments: { $each: { replies: true } } },
		})
		let thread = createCommentThread(
			loaded,
			{ from: 25_000, to: 25_000 + quote.length },
			"Review this",
		)
		if (!thread) throw new Error("Comment not created")

		await replaceCliDocumentContent(loaded, replacement)

		expect(loaded.content.toString()).toBe(replacement)
		expect(loaded.archivedContent).toHaveLength(1)
		expect(thread.anchor.quote.length).toBeLessThanOrEqual(1_000)
		expect(getCommentRange(loaded, thread.anchor).orphaned).toBe(true)

		let historical = await Document.load(loaded.$jazz.id, {
			resolve: {
				content: true,
				assets: true,
				archivedContent: { $each: { content: true } },
			},
		})
		if (!historical.$isLoaded) throw new Error("History not loaded")
		let edits = getEditHistory(historical)
		expect(getContentAtEdit(historical, edits.length - 1)).toBe(replacement)
	})
})
