import { beforeEach, describe, expect, test } from "vitest"
import * as Option from "effect/Option"
import { readFile } from "node:fs/promises"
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
import { Document, UserAccount, createSpace } from "@/schema"
import {
	type JazzContext,
	loadAccount,
	compactCliDocument,
	searchDocs,
	readPatchInput,
	replaceCliDocumentContent,
	summarizeDoc,
} from "@/cli/runtime"

describe("CLI document loading", () => {
	let account: JazzContext["account"]

	beforeEach(async () => {
		await setupJazzTestSync()
		account = await createJazzTestAccount({
			isCurrentActiveAccount: true,
			AccountSchema: UserAccount,
		})
	})

	test("searches personal and space content once by default, respecting scope and archives", async () => {
		let personal = await createPersonalDocument(account, "# Comet")
		let shared = await createPersonalDocument(account, "# Sky\nComet")
		let archived = await createPersonalDocument(account, "# Comet archived")
		archived.$jazz.set("deletedAt", new Date())
		let root = await account.$jazz.ensureLoaded({
			resolve: { root: { spaces: true } },
		})
		let space = createSpace("Team", root.root)
		shared.$jazz.set("spaceId", space.$jazz.id)
		let team = await space.$jazz.ensureLoaded({ resolve: { documents: true } })
		team.documents.$jazz.push(shared)
		let loaded = await loadAccount({ account, isConnected: () => false })
		function search(scope?: string) {
			return searchDocs(loaded, scope, { query: "comet" }, 5000)
		}
		expect(await search()).toMatchObject([
			{ documentId: personal.$jazz.id },
			{
				documentId: shared.$jazz.id,
				spaceName: "Team",
				matches: [{ line: 2, snippet: "Comet" }],
			},
		])
		expect(await search("personal")).toMatchObject([
			{ documentId: personal.$jazz.id },
		])
		expect(await search("space:" + space.$jazz.id)).toMatchObject([
			{ documentId: shared.$jazz.id },
		])
	})

	test("reads exact patch strings and files including whitespace and empty replacements", async () => {
		let file = "cli.ts"
		expect(await readPatchInput("old", Option.none(), Option.some(file))).toBe(
			await readFile(file, "utf8"),
		)
		expect(await readPatchInput("new", Option.some(""), Option.none())).toBe("")
		expect(
			await readPatchInput("old", Option.some("a\\nb"), Option.none()),
		).toBe("a\\nb")
		await expect(
			readPatchInput("old", Option.some(""), Option.none()),
		).rejects.toThrow(/empty/)
	})

	test("summarizes documents from metadata", async () => {
		let doc = await createPersonalDocument(account, "# Fast title\n\nBody")

		expect(summarizeDoc(doc).title).toBe("Fast title")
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
