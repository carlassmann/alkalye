import { beforeEach, describe, expect, test } from "vitest"
import { createJazzTestAccount, setupJazzTestSync } from "jazz-tools/testing"
import {
	applyInitialDocumentMetadata,
	createPersonalDocument,
} from "@/app/features/documents"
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
	moveCliDocument,
	replaceCliDocumentContent,
	summarizeDoc,
} from "@/cli/runtime"

describe("CLI document loading", () => {
	let account: Awaited<
		ReturnType<typeof createJazzTestAccount<typeof UserAccount>>
	>

	beforeEach(async () => {
		await setupJazzTestSync()
		account = await createJazzTestAccount({
			isCurrentActiveAccount: true,
			AccountSchema: UserAccount,
		})
	})

	test("summarizes documents from metadata", async () => {
		let doc = await createPersonalDocument(account, "# Fast title\n\nBody")

		expect(summarizeDoc(doc).title).toBe("Fast title")
	})

	test("moves a tagged document between folders and scopes independently or together", async () => {
		let content = applyInitialDocumentMetadata(
			"---\ntitle: Notes\ntags: a\n---\n\nBody",
			"/Work/",
			["a", " b ", ""],
		)
		let doc = await createPersonalDocument(account, content)
		expect(doc.tags).toEqual(["a", "b"])
		expect(doc.path).toBe("Work")
		let loaded = await account.$jazz.ensureLoaded({
			resolve: {
				profile: true,
				root: {
					documents: true,
					inactiveDocuments: true,
					spaces: { $each: { documents: true, $onError: "catch" } },
				},
			},
		})
		let space = createSpace("Team", loaded.root)
		let spaceId = space.$jazz.id
		let id = doc.$jazz.id
		await moveCliDocument(
			loaded,
			id,
			{ kind: "space", spaceId },
			"/Shared/Notes/",
		)
		expect(doc.spaceId).toBe(spaceId)
		expect(doc.path).toBe("Shared/Notes")
		await moveCliDocument(loaded, id, undefined, "Drafts")
		expect(doc.spaceId).toBe(spaceId)
		await moveCliDocument(loaded, id, { kind: "personal" }, undefined)
		expect(doc.spaceId).toBeUndefined()
		expect(doc.path).toBe("Drafts")
		await moveCliDocument(loaded, id, undefined, null)
		expect(doc.path).toBeUndefined()
		expect(doc.content.toString()).toBe(
			"---\ntitle: Notes\ntags: a, b\n---\n\nBody",
		)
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
