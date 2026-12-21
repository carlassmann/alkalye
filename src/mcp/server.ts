import { createHash } from "node:crypto"
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server"
import { z } from "zod"
import {
	applyFolderPathToContent,
	applyInitialDocumentMetadata,
	createPersonalDocument,
	deletePersonalDocument,
	getDocumentTitle,
	moveDocumentToSpace,
	replaceDocumentContent,
	syncDocumentMetadata,
} from "@/app/features/documents"
import { getPath } from "@/app/features/editor"
import { createSpace, createSpaceDocument, Space } from "@/schema"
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
						? [documentSummary(document, undefined)]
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
											? [documentSummary(document, space.$jazz.id)]
											: [],
									),
								},
							]
						: [],
				)
				return toolResult({ personal, spaces })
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
			...toolMetadata(
				z.object({
					documentId: z.string(),
					revision: z.string(),
					updatedAt: z.string(),
				}),
			),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ documentId, content, expectedRevision }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				requireWriteAccess(document.$jazz.owner, account.$jazz.id)
				let currentContent = document.content.toString()
				if (documentRevision(currentContent) !== expectedRevision) {
					return toolError(
						"Document changed since it was read. Read it again before editing.",
					)
				}
				if (!(await replaceDocumentContent(document, content))) {
					return toolError("Document is being edited. Try again shortly.")
				}
				document.$jazz.set("updatedAt", new Date())
				await sync()
				return toolResult({
					documentId,
					revision: documentRevision(content),
					updatedAt: document.updatedAt.toISOString(),
				})
			}),
	)

	server.registerTool(
		"create_document",
		{
			title: "Create document",
			description:
				"Create a personal document or pass spaceId for a writable space. Optionally set a folder path and add tags.",
			inputSchema: z.object({
				spaceId: z.string().optional(),
				content: z.string(),
				path: z.string().optional(),
				tags: z.array(z.string()).optional(),
			}),
			...toolMetadata(
				z.object({
					documentId: z.string(),
					spaceId: z.string().optional(),
					title: z.string(),
					path: z.string().nullable(),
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
		async ({ spaceId, content: markdown, path, tags }) =>
			withUser(credential, async (account, sync) => {
				let content = applyInitialDocumentMetadata(markdown, path, tags)
				if (!spaceId) {
					let document = await createPersonalDocument(account, content)
					await sync()
					return toolResult({
						documentId: document.$jazz.id,
						title: getDocumentTitle(content),
						path: getPath(content),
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
					path: getPath(content),
					revision: documentRevision(content),
				})
			}),
	)

	server.registerTool(
		"move_document",
		{
			title: "Move document",
			description:
				"Move a document to a folder or space, or both. Set path to null or an empty string for root and spaceId to null for personal. Omit either to keep it unchanged.",
			inputSchema: z.object({
				documentId: z.string(),
				spaceId: z.string().nullable().optional(),
				path: z.string().nullable().optional(),
			}),
			...toolMetadata(
				z.object({
					documentId: z.string(),
					spaceId: z.string().nullable(),
					path: z.string().nullable(),
					revision: z.string(),
					updatedAt: z.string(),
				}),
			),
			annotations: writeAnnotations(false),
		},
		async ({ documentId, spaceId, path }) =>
			withUser(credential, async (account, sync) => {
				if (spaceId === undefined && path === undefined)
					return toolError("Provide spaceId, path, or both.")
				let { document, loaded } = await locateUserDocument(account, documentId)
				let accountId = account.$jazz.id
				requireWriteAccess(document.$jazz.owner, accountId)
				let currentSpaceId = document.spaceId
				let changeSpace =
					spaceId !== undefined && spaceId !== (currentSpaceId ?? null)
				let destination = null
				if (changeSpace) {
					if (document.$jazz.owner.getRoleOf(accountId) !== "admin")
						return toolError(
							"Moving between spaces requires document admin access.",
						)
					if (currentSpaceId) {
						let source = loaded.root.spaces?.find(
							space => space?.$jazz.id === currentSpaceId,
						)
						if (!source?.$isLoaded)
							return toolError("Source space is unavailable.")
						requireWriteAccess(source.$jazz.owner, accountId)
					}
					if (spaceId !== null) {
						let target = loaded.root.spaces?.find(
							space => space?.$jazz.id === spaceId,
						)
						if (!target?.$isLoaded) return toolError("Space not found")
						requireWriteAccess(target.$jazz.owner, accountId)
						destination = { id: target.$jazz.id, name: target.name }
					}
				}
				if (path !== undefined) {
					let content = document.content.toString()
					let next = applyFolderPathToContent(content, path)
					if (next !== content) {
						if (!(await replaceDocumentContent(document, next)))
							return toolError("Document is being edited. Try again shortly.")
						document.$jazz.set("updatedAt", new Date())
						syncDocumentMetadata(document)
					}
				}
				if (changeSpace) {
					await moveDocumentToSpace({
						doc: document,
						currentSpaceId,
						destination,
						me: loaded,
					})
				}
				await sync()
				let content = document.content.toString()
				return toolResult({
					documentId,
					spaceId: document.spaceId ?? null,
					path: getPath(content),
					revision: documentRevision(content),
					updatedAt: document.updatedAt.toISOString(),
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
		"create_space",
		{
			title: "Create space",
			description: "Create a space in the connected user’s account.",
			inputSchema: z.object({ name: z.string().min(1).max(100) }),
			...toolMetadata(z.object({ spaceId: z.string(), name: z.string() })),
			annotations: writeAnnotations(false),
		},
		async ({ name }) =>
			withUser(credential, async (account, sync) => {
				let loaded = await account.$jazz.ensureLoaded({
					resolve: { root: { spaces: true } },
				})
				let space = createSpace(name, loaded.root)
				await sync()
				return toolResult({ spaceId: space.$jazz.id, name: space.name })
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

async function findUserDocument(
	account: Awaited<ReturnType<typeof openUserAccount>>["account"],
	documentId: string,
) {
	let { document } = await locateUserDocument(account, documentId)
	return document
}

async function locateUserDocument(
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
	return { document, loaded }
}

function documentSummary(
	document: {
		$jazz: { id: string }
		content: { toString(): string }
		updatedAt: Date
	},
	spaceId: string | undefined,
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
