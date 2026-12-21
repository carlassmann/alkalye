import { createHash } from "node:crypto"
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server"
import { z } from "zod"
import type { co } from "jazz-tools"
import {
	type DocumentEdit,
	type DocumentSearchOptions,
	type SearchDocument,
	appendDocumentContent,
	matchesDocumentFilters,
	needsMetadataBackfill,
	patchDocumentContent,
	searchDocuments,
	searchableCachedDocument,
	searchableDocument,
	syncDocumentMetadata,
	createPersonalDocument,
	deletePersonalDocument,
	getDocumentTitle,
	replaceDocumentContent,
} from "@/app/features/documents"
import { createSpaceDocument, Document, Space } from "@/schema"
import {
	addCommentReply,
	createCommentThreadFromQuote,
	getCommentRange,
	getVisibleCommentThreads,
	reopenCommentThread,
	resolveCommentThread,
} from "@/app/features/comments"
import { setDocumentTitle } from "@/cli/document-title"
import { connectionCredentialsSchema } from "./credentials"
import { getMcpConfig } from "./config"
import { openUserAccount, runWithUserAccount } from "./jazz"
import { toolSecurityMetadata } from "./metadata"

export { createAlkalyeServer, mcpHandler }

let editResultSchema = z.object({
	documentId: z.string(),
	revision: z.string(),
	updatedAt: z.string(),
})
let documentSummarySchema = z.object({
	documentId: z.string(),
	spaceId: z.string().optional(),
	title: z.string(),
	updatedAt: z.string(),
	revision: z.string(),
})
let commentReplySchema = z.object({
	replyId: z.string(),
	body: z.string(),
	authorName: z.string().nullable(),
	createdAt: z.string(),
})
let commentSchema = z.object({
	commentId: z.string(),
	quote: z.string(),
	from: z.number().nullable(),
	to: z.number().nullable(),
	orphaned: z.boolean(),
	resolved: z.boolean(),
	createdAt: z.string(),
	updatedAt: z.string(),
	replies: z.array(commentReplySchema),
})

let mcpHandler = createMcpHandler(
	context => createAlkalyeServer(context.authInfo?.token),
	{ legacy: "reject", responseMode: "json" },
)

function createAlkalyeServer(credential: string | undefined) {
	let server = new McpServer(
		{
			name: "alkalye",
			version: "0.1.0",
			websiteUrl: "https://www.alkalye.com",
		},
		{
			instructions:
				"Act as the connected user, with their existing Jazz permissions. Read before editing and pass the returned revision to every update.",
		},
	)

	server.registerTool(
		"list_documents",
		{
			title: "List documents",
			description: "List the connected user’s documents and spaces.",
			inputSchema: z.object({}),
			...toolMetadata(
				z.object({
					personal: z.array(documentSummarySchema),
					spaces: z.array(
						z.object({
							spaceId: z.string(),
							name: z.string(),
							documents: z.array(documentSummarySchema),
						}),
					),
				}),
			),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () =>
			withUser(credential, async account => {
				return toolResult(await documentCatalog(account, documentSummary))
			}),
	)

	server.registerTool(
		"search_documents",
		{
			title: "Search documents",
			description:
				"Find active documents matching every query term across title, tags, path and text. Use spaceId personal for personal documents or a space ID for one space.",
			inputSchema: z.object({
				query: z.string().optional(),
				spaceId: z.string().optional(),
				pathPrefix: z.string().optional(),
				tag: z.string().optional(),
				limit: z.number().int().min(1).max(100).optional(),
			}),
			...toolMetadata(
				z.object({
					results: z.array(
						z.object({
							documentId: z.string(),
							spaceId: z.string().optional(),
							spaceName: z.string().optional(),
							title: z.string(),
							path: z.string().nullable(),
							tags: z.array(z.string()),
							updatedAt: z.string(),
							score: z.number(),
							matches: z.array(
								z.object({ line: z.number(), snippet: z.string() }),
							),
						}),
					),
				}),
			),
			annotations: readAnnotations(),
		},
		async options =>
			withUser(credential, async account => {
				let spaceId = options.spaceId?.trim() || undefined
				if (
					!options.query?.trim() &&
					!spaceId &&
					!options.pathPrefix?.trim() &&
					!options.tag?.trim()
				)
					return toolError("Provide query, spaceId, pathPrefix or tag.")
				let searchOptions: DocumentSearchOptions = {
					...options,
					spaceId: spaceId === "personal" ? null : spaceId,
				}
				let docs = await loadSearchDocuments(account, searchOptions)
				return toolResult({
					results: searchDocuments(docs, searchOptions),
				})
			}),
	)

	server.registerTool(
		"get_document",
		{
			title: "Read document",
			description:
				"Read a shared Alkalye document, including its current revision for conflict-safe editing.",
			inputSchema: z.object({ documentId: z.string() }),
			...toolMetadata(
				z.object({
					documentId: z.string(),
					title: z.string(),
					content: z.string(),
					revision: z.string(),
					updatedAt: z.string(),
				}),
			),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ documentId }) =>
			withUser(credential, async account => {
				let document = await findUserDocument(account, documentId)
				let content = document.content.toString()
				return toolResult({
					documentId,
					title: getDocumentTitle(content),
					content,
					revision: documentRevision(content),
					updatedAt: document.updatedAt.toISOString(),
				})
			}),
	)

	server.registerTool(
		"update_document",
		{
			title: "Update document",
			description:
				"Replace a shared document only if its revision still matches the last read. Preserves anchored comments.",
			inputSchema: z.object({
				documentId: z.string(),
				content: z.string(),
				expectedRevision: z.string(),
			}),
			...toolMetadata(editResultSchema),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		input =>
			editDocument(credential, input, () => ({
				ok: true,
				content: input.content,
			})),
	)

	server.registerTool(
		"append_document",
		{
			title: "Append to document",
			description:
				"Append Markdown at the end or under a unique heading. Pass expectedRevision to reject intervening changes.",
			inputSchema: z.object({
				documentId: z.string(),
				text: z.string().min(1),
				heading: z.string().optional(),
				expectedRevision: z.string().optional(),
			}),
			...toolMetadata(editResultSchema),
			annotations: writeAnnotations(false),
		},
		input =>
			editDocument(credential, input, current =>
				appendDocumentContent(current, input.text, input),
			),
	)

	server.registerTool(
		"patch_document",
		{
			title: "Patch document",
			description:
				"Replace exact text at the revision returned by get_document. Use replaceAll for repeated matches.",
			inputSchema: z.object({
				documentId: z.string(),
				expectedRevision: z.string(),
				oldText: z.string().min(1),
				newText: z.string(),
				replaceAll: z.boolean().optional(),
			}),
			...toolMetadata(editResultSchema.extend({ replacements: z.number() })),
			annotations: writeAnnotations(false),
		},
		input =>
			editDocument(credential, input, current =>
				patchDocumentContent(current, input),
			),
	)

	server.registerTool(
		"create_document",
		{
			title: "Create document",
			description:
				"Create a personal document, or pass spaceId to create in one of the user’s spaces.",
			inputSchema: z.object({
				spaceId: z.string().optional(),
				content: z.string(),
			}),
			...toolMetadata(
				z.object({
					documentId: z.string(),
					spaceId: z.string().optional(),
					title: z.string(),
					revision: z.string(),
				}),
			),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ spaceId, content }) =>
			withUser(credential, async (account, sync) => {
				if (!spaceId) {
					let document = await createPersonalDocument(account, content)
					await sync()
					return toolResult({
						documentId: document.$jazz.id,
						title: getDocumentTitle(content),
						revision: documentRevision(content),
					})
				}
				let loaded = await account.$jazz.ensureLoaded({
					resolve: {
						root: {
							spaces: {
								$each: { documents: true, $onError: "catch" },
							},
						},
					},
				})
				let space = (loaded.root.spaces ?? []).find(
					candidate => candidate?.$jazz.id === spaceId,
				)
				if (!space?.$isLoaded) throw new Error("Space not found")
				let writableSpace = await Space.load(spaceId, {
					resolve: { documents: true },
					loadAs: account,
				})
				if (!writableSpace.$isLoaded) throw new Error("Space is unavailable")
				requireWriteAccess(writableSpace.$jazz.owner, account.$jazz.id)
				let document = createSpaceDocument(
					writableSpace.$jazz.owner,
					writableSpace.$jazz.id,
					content,
					account,
				)
				writableSpace.documents.$jazz.push(document)
				await sync()
				return toolResult({
					documentId: document.$jazz.id,
					spaceId,
					title: getDocumentTitle(content),
					revision: documentRevision(content),
				})
			}),
	)

	server.registerTool(
		"rename_document",
		{
			title: "Rename document",
			description:
				"Change a shared document's Markdown title using a conflict-safe revision check.",
			inputSchema: z.object({
				documentId: z.string(),
				title: z.string().min(1).max(200),
				expectedRevision: z.string(),
			}),
			...toolMetadata(
				z.object({
					documentId: z.string(),
					title: z.string(),
					revision: z.string(),
				}),
			),
			annotations: writeAnnotations(false),
		},
		async ({ documentId, title, expectedRevision }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				requireWriteAccess(document.$jazz.owner, account.$jazz.id)
				let content = document.content.toString()
				if (documentRevision(content) !== expectedRevision) {
					return toolError(
						"Document changed since it was read. Read it again before renaming.",
					)
				}
				let nextContent = setDocumentTitle(content, title)
				if (!(await replaceDocumentContent(document, nextContent))) {
					return toolError("Document is being edited. Try again shortly.")
				}
				document.$jazz.set("updatedAt", new Date())
				await sync()
				return toolResult({
					documentId,
					title,
					revision: documentRevision(nextContent),
				})
			}),
	)

	server.registerTool(
		"archive_document",
		{
			title: "Archive document",
			description: "Archive a document you administer. It remains recoverable.",
			inputSchema: z.object({ documentId: z.string() }),
			...toolMetadata(
				z.object({ documentId: z.string(), archived: z.literal(true) }),
			),
			annotations: writeAnnotations(true),
		},
		async ({ documentId }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				requireWriteAccess(document.$jazz.owner, account.$jazz.id)
				let result = await deletePersonalDocument(document)
				if (result.type === "error") return toolError(result.error)
				await sync()
				return toolResult({ documentId, archived: true })
			}),
	)

	server.registerTool(
		"list_comments",
		{
			title: "List comments",
			description:
				"List visible comment threads and replies on a shared document.",
			inputSchema: z.object({ documentId: z.string() }),
			...toolMetadata(
				z.object({
					documentId: z.string(),
					comments: z.array(commentSchema),
				}),
			),
			annotations: readAnnotations(),
		},
		async ({ documentId }) =>
			withUser(credential, async account => {
				let document = await findUserDocument(account, documentId)
				return toolResult({
					documentId,
					comments: getVisibleCommentThreads(document).map(thread =>
						summarizeComment(document, thread),
					),
				})
			}),
	)

	server.registerTool(
		"add_comment",
		{
			title: "Add comment",
			description:
				"Add a comment anchored to an exact quote in a shared document.",
			inputSchema: z.object({
				documentId: z.string(),
				quote: z.string().min(1),
				body: z.string().min(1),
			}),
			...toolMetadata(commentSchema),
			annotations: writeAnnotations(false),
		},
		async ({ documentId, quote, body }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				requireWriteAccess(document.$jazz.owner, account.$jazz.id)
				let profile = await account.$jazz.ensureLoaded({
					resolve: { profile: true },
				})
				let thread = createCommentThreadFromQuote(
					document,
					quote,
					body,
					profile.profile.name,
				)
				if (!thread) return toolError("Quote not found in document")
				await sync()
				return toolResult(summarizeComment(document, thread))
			}),
	)

	server.registerTool(
		"reply_to_comment",
		{
			title: "Reply to comment",
			description: "Reply to a visible comment thread on a shared document.",
			inputSchema: z.object({
				documentId: z.string(),
				commentId: z.string(),
				body: z.string().min(1),
			}),
			...toolMetadata(commentSchema),
			annotations: writeAnnotations(false),
		},
		async ({ documentId, commentId, body }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				requireWriteAccess(document.$jazz.owner, account.$jazz.id)
				let thread = findComment(document, commentId)
				let profile = await account.$jazz.ensureLoaded({
					resolve: { profile: true },
				})
				addCommentReply(thread, body, profile.profile.name)
				await sync()
				return toolResult(summarizeComment(document, thread))
			}),
	)

	server.registerTool(
		"set_comment_resolved",
		{
			title: "Resolve or reopen comment",
			description: "Resolve or reopen a visible comment thread.",
			inputSchema: z.object({
				documentId: z.string(),
				commentId: z.string(),
				resolved: z.boolean(),
			}),
			...toolMetadata(commentSchema),
			annotations: writeAnnotations(false),
		},
		async ({ documentId, commentId, resolved }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				requireWriteAccess(document.$jazz.owner, account.$jazz.id)
				let thread = findComment(document, commentId)
				if (resolved) resolveCommentThread(thread)
				else reopenCommentThread(thread)
				await sync()
				return toolResult(summarizeComment(document, thread))
			}),
	)

	server.registerTool(
		"rename_space",
		{
			title: "Rename space",
			description: "Rename a space when you have write access.",
			inputSchema: z.object({
				spaceId: z.string(),
				name: z.string().min(1).max(100),
			}),
			...toolMetadata(z.object({ spaceId: z.string(), name: z.string() })),
			annotations: writeAnnotations(false),
		},
		async ({ spaceId, name }) =>
			withUser(credential, async (account, sync) => {
				let loaded = await account.$jazz.ensureLoaded({
					resolve: { root: { spaces: true } },
				})
				let reference = (loaded.root.spaces ?? []).find(
					space => space?.$jazz.id === spaceId,
				)
				if (!reference) throw new Error("Space not found")
				let space = await Space.load(spaceId, { loadAs: account })
				if (!space.$isLoaded) throw new Error("Space is unavailable")
				requireWriteAccess(space.$jazz.owner, account.$jazz.id)
				space.$jazz.set("name", name)
				space.$jazz.set("updatedAt", new Date())
				await sync()
				return toolResult({ spaceId, name })
			}),
	)

	return server
}

async function withUser(
	credential: string | undefined,
	operation: (
		account: Awaited<ReturnType<typeof openUserAccount>>["account"],
		sync: () => Promise<void>,
	) => Promise<ReturnType<typeof toolResult> | ReturnType<typeof toolError>>,
) {
	if (!credential) return authenticationRequired()
	let config = getMcpConfig()
	try {
		let credentials = await config.tokens.open(
			"connection",
			credential,
			connectionCredentialsSchema,
		)
		return await runWithUserAccount(
			config.syncServer,
			credentials,
			async user => {
				await user.account.$jazz.waitForAllCoValuesSync({ timeout: 10_000 })
				return operation(user.account, async () => {
					await user.account.$jazz.waitForAllCoValuesSync({ timeout: 10_000 })
				})
			},
		)
	} catch (error) {
		if (!isPublicToolError(error)) console.error("[mcp] tool failed", error)
		return toolError(publicToolError(error))
	}
}

async function documentCatalog<T>(
	account: Awaited<ReturnType<typeof openUserAccount>>["account"],
	project: (
		document: Parameters<typeof searchableDocument>[0],
		spaceId?: string,
		spaceName?: string,
	) => T,
) {
	let loaded = await account.$jazz.ensureLoaded({
		resolve: {
			root: {
				documents: {
					$each: { content: true, $onError: "catch" },
				},
				spaces: {
					$each: {
						documents: {
							$each: { content: true, $onError: "catch" },
						},
						$onError: "catch",
					},
				},
			},
		},
	})
	let sharedSpaceIds = new Set(
		(loaded.root.spaces ?? []).flatMap(space =>
			space?.$isLoaded ? [space.$jazz.id] : [],
		),
	)
	let personal = loaded.root.documents.flatMap(document =>
		document?.$isLoaded &&
		!document.deletedAt &&
		(!document.spaceId || !sharedSpaceIds.has(document.spaceId))
			? [project(document)]
			: [],
	)
	let spaces = (loaded.root.spaces ?? []).flatMap(space =>
		space?.$isLoaded
			? [
					{
						spaceId: space.$jazz.id,
						name: space.name,
						documents: space.documents.flatMap(document =>
							document?.$isLoaded && !document.deletedAt
								? [project(document, space.$jazz.id, space.name)]
								: [],
						),
					},
				]
			: [],
	)
	return { personal, spaces }
}

async function loadSearchDocuments(
	account: Awaited<ReturnType<typeof openUserAccount>>["account"],
	options: DocumentSearchOptions,
): Promise<SearchDocument[]> {
	let candidates: Array<{
		doc: co.loaded<typeof Document>
		spaceId?: string
		spaceName?: string
	}> = []

	if (options.spaceId === null) {
		let loaded = await account.$jazz.ensureLoaded({
			resolve: {
				root: {
					documents: { $each: { $onError: "catch" } },
					spaces: { $each: { $onError: "catch" } },
				},
			},
		})
		let sharedSpaceIds = new Set(
			(loaded.root.spaces ?? []).flatMap(space =>
				space?.$isLoaded ? [space.$jazz.id] : [],
			),
		)
		for (let doc of loaded.root.documents) {
			if (
				doc?.$isLoaded &&
				!doc.deletedAt &&
				(!doc.spaceId || !sharedSpaceIds.has(doc.spaceId))
			) {
				candidates.push({ doc })
			}
		}
	} else if (options.spaceId !== undefined) {
		let loaded = await account.$jazz.ensureLoaded({
			resolve: {
				root: {
					spaces: { $each: { $onError: "catch" } },
				},
			},
		})
		let match = (loaded.root.spaces ?? []).find(
			space => space?.$isLoaded && space.$jazz.id === options.spaceId,
		)
		if (!match?.$isLoaded) return []
		let space = await match.$jazz.ensureLoaded({
			resolve: { documents: { $each: { $onError: "catch" } } },
		})
		for (let doc of space.documents) {
			if (doc?.$isLoaded && !doc.deletedAt) {
				candidates.push({
					doc,
					spaceId: space.$jazz.id,
					spaceName: space.name,
				})
			}
		}
	} else {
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
		let availableSpaces = (loaded.root.spaces ?? []).flatMap(space =>
			space?.$isLoaded ? [space] : [],
		)
		let sharedSpaceIds = new Set(availableSpaces.map(space => space.$jazz.id))
		for (let doc of loaded.root.documents) {
			if (
				doc?.$isLoaded &&
				!doc.deletedAt &&
				(!doc.spaceId || !sharedSpaceIds.has(doc.spaceId))
			) {
				candidates.push({ doc })
			}
		}
		for (let space of availableSpaces) {
			for (let doc of space.documents) {
				if (doc?.$isLoaded && !doc.deletedAt) {
					candidates.push({
						doc,
						spaceId: space.$jazz.id,
						spaceName: space.name,
					})
				}
			}
		}
	}

	let hasQuery = Boolean(options.query?.trim())
	let ready: SearchDocument[] = []
	let needsContent: typeof candidates = []
	for (let entry of candidates) {
		if (!needsMetadataBackfill(entry.doc)) {
			let cached = searchableCachedDocument(
				entry.doc,
				entry.spaceId,
				entry.spaceName,
			)
			if (!matchesDocumentFilters(cached, options)) continue
			if (!hasQuery) {
				ready.push(cached)
				continue
			}
		}
		needsContent.push(entry)
	}

	let loadedDocs = await Promise.all(
		needsContent.map(async entry => {
			try {
				let loaded = await entry.doc.$jazz.ensureLoaded({
					resolve: { content: true },
				})
				return loaded.$isLoaded
					? [searchableDocument(loaded, entry.spaceId, entry.spaceName)]
					: []
			} catch {
				return []
			}
		}),
	)

	return [...ready, ...loadedDocs.flat()]
}

function editDocument(
	credential: string | undefined,
	input: { documentId: string; expectedRevision?: string },
	edit: DocumentEdit,
) {
	return withUser(credential, async (account, sync) => {
		let { documentId, expectedRevision } = input
		let document = await findUserDocument(account, documentId)
		requireWriteAccess(document.$jazz.owner, account.$jazz.id)
		let current = document.content.toString()
		if (
			expectedRevision !== undefined &&
			documentRevision(current) !== expectedRevision
		) {
			return toolError(
				"Document changed since it was read. Read it again before editing.",
			)
		}
		let result = edit(current)
		if (!result.ok) return toolError(result.error)
		if (!(await replaceDocumentContent(document, result.content)))
			return toolError("Document is being edited. Try again shortly.")
		document.$jazz.set("updatedAt", new Date())
		syncDocumentMetadata(document)
		await sync()
		return toolResult({
			documentId,
			revision: documentRevision(result.content),
			updatedAt: document.updatedAt.toISOString(),
			...(result.replacements !== undefined
				? { replacements: result.replacements }
				: {}),
		})
	})
}

async function findUserDocument(
	account: Awaited<ReturnType<typeof openUserAccount>>["account"],
	documentId: string,
) {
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
	let candidates = [
		...loaded.root.documents.values(),
		...(loaded.root.spaces ?? []).flatMap(space =>
			space?.$isLoaded ? [...space.documents.values()] : [],
		),
	]
	let reference = candidates.find(document => document?.$jazz.id === documentId)
	if (!reference?.$isLoaded) throw new Error("Document not found")
	let document = await reference.$jazz.ensureLoaded({
		resolve: { content: true, comments: { $each: { replies: true } } },
	})
	if (!document.$isLoaded) throw new Error("Document is unavailable")
	if (document.deletedAt) throw new Error("Document is archived")
	return document
}

function documentSummary(
	document: {
		$jazz: { id: string }
		content: { toString(): string }
		updatedAt: Date
	},
	spaceId?: string,
) {
	let content = document.content.toString()
	let summary = {
		documentId: document.$jazz.id,
		title: getDocumentTitle(content),
		updatedAt: document.updatedAt.toISOString(),
		revision: documentRevision(content),
	}
	return spaceId ? { ...summary, spaceId } : summary
}

function publicToolError(error: unknown) {
	if (!isPublicToolError(error)) {
		return "The requested action could not be completed. Check your permissions and try again."
	}
	return error.message
}

function isPublicToolError(error: unknown): error is Error {
	if (!(error instanceof Error)) return false
	let safeMessages = new Set([
		"You do not have write access",
		"MCP connection is disconnected",
		"Space not found",
		"Space is unavailable",
		"Document not found",
		"Document is unavailable",
		"Document is archived",
		"Comment not found",
	])
	return safeMessages.has(error.message)
}

function requireWriteAccess(
	group: { getRoleOf(id: string): string | undefined },
	accountId: string,
) {
	let role = group.getRoleOf(accountId)
	if (role !== "admin" && role !== "manager" && role !== "writer")
		throw new Error("You do not have write access")
}

function documentRevision(content: string) {
	return createHash("sha256").update(content).digest("base64url")
}

function findComment(
	document: Awaited<ReturnType<typeof findUserDocument>>,
	commentId: string,
) {
	let thread = getVisibleCommentThreads(document).find(
		candidate => candidate.$jazz.id === commentId,
	)
	if (!thread) throw new Error("Comment not found")
	return thread
}

function summarizeComment(
	document: Awaited<ReturnType<typeof findUserDocument>>,
	thread: ReturnType<typeof getVisibleCommentThreads>[number],
) {
	let range = getCommentRange(document, thread.anchor)
	let replies = Array.from(thread.replies.values()).flatMap(reply =>
		reply?.$isLoaded && !reply.deletedAt
			? [
					{
						replyId: reply.$jazz.id,
						body: reply.body,
						authorName: reply.authorName ?? null,
						createdAt: reply.createdAt.toISOString(),
					},
				]
			: [],
	)
	return {
		commentId: thread.$jazz.id,
		quote: thread.anchor.quote,
		from: range.orphaned ? null : range.from,
		to: range.orphaned ? null : range.to,
		orphaned: range.orphaned,
		resolved: Boolean(thread.resolvedAt),
		createdAt: thread.createdAt.toISOString(),
		updatedAt: thread.updatedAt.toISOString(),
		replies,
	}
}

function readAnnotations() {
	return {
		readOnlyHint: true,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: false,
	}
}

function writeAnnotations(destructive: boolean) {
	return {
		readOnlyHint: false,
		destructiveHint: destructive,
		idempotentHint: false,
		openWorldHint: false,
	}
}

function toolMetadata<Output extends z.ZodType>(outputSchema: Output) {
	return {
		outputSchema,
		_meta: toolSecurityMetadata(),
	}
}

function toolResult(data: Record<string, unknown>) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(data) }],
		structuredContent: data,
	}
}

function toolError(message: string) {
	return {
		isError: true,
		content: [{ type: "text" as const, text: message }],
	}
}

function authenticationRequired() {
	let { baseUrl } = getMcpConfig()
	let metadata = new URL(
		"/.well-known/oauth-protected-resource",
		baseUrl,
	).toString()
	return {
		...toolError("Authentication required"),
		_meta: { "mcp/www_authenticate": `Bearer resource_metadata="${metadata}"` },
	}
}
