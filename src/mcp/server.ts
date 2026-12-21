import { createHash } from "node:crypto"
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server"
import { z } from "zod"
import {
	createPersonalDocument,
	deletePersonalDocument,
	getDocumentTitle,
	replaceDocumentContent,
} from "@/app/features/documents"
import {
	resolveSpaceByRef,
	formatAmbiguousSpace,
	loadSpaceTrees,
} from "@/app/features/spaces"
import { createSpaceDocument, Space } from "@/schema"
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

let folderTreeSchema = z.object({
	documents: z.number(),
	rootDocuments: z.number(),
	folders: z.array(z.object({ path: z.string(), documents: z.number() })),
})
let spaceFilter = z
	.string()
	.optional()
	.describe("Use personal, a space ID, or a case-insensitive space name.")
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
				"Act as the connected user, with their existing Jazz permissions. Call list_spaces first to inspect spaces (notebooks) and existing folder paths before creating or filing notes. When the request matches an existing space, use it instead of defaulting to personal. Set folders and tags in YAML frontmatter with path: projects/roadmap and tags: planning, notes. Link documents with [[documentId|Title]]. Read before editing and pass the returned revision to every update.",
		},
	)

	server.registerTool(
		"list_spaces",
		{
			title: "List spaces and folders",
			description:
				"Discover personal folders, spaces, roles, and active document counts directly in each folder.",
			inputSchema: z.object({}),
			...toolMetadata(
				z.object({
					personal: folderTreeSchema,
					spaces: z.array(
						folderTreeSchema.extend({
							spaceId: z.string(),
							name: z.string(),
							role: z.string().nullable(),
						}),
					),
				}),
			),
			annotations: readAnnotations(),
		},
		async () =>
			withUser(credential, async account =>
				toolResult(await loadSpaceTrees(account)),
			),
	)

	server.registerTool(
		"list_documents",
		{
			title: "List documents",
			description: "List documents across all spaces or filter by space.",
			inputSchema: z.object({ space: spaceFilter }),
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
			annotations: readAnnotations(),
		},
		async ({ space: ref }) =>
			withUser(credential, async account => {
				if (isPersonalSpaceRef(ref)) {
					let loaded = await account.$jazz.ensureLoaded({
						resolve: {
							root: {
								documents: {
									$each: { content: true, $onError: "catch" },
								},
								spaces: { $each: { $onError: "catch" } },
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
					return toolResult({ personal, spaces: [] })
				}
				if (ref !== undefined) {
					let loaded = await account.$jazz.ensureLoaded({
						resolve: {
							root: {
								spaces: { $each: { $onError: "catch" } },
							},
						},
					})
					let available = (loaded.root.spaces ?? []).flatMap(space =>
						space?.$isLoaded ? [space] : [],
					)
					let result = resolveSpaceByRef(available, ref)
					if (result.status === "ambiguous")
						return toolError(formatAmbiguousSpace(result.matches))
					if (result.status === "not_found") return toolError("Space not found")
					let space = await result.space.$jazz.ensureLoaded({
						resolve: {
							documents: { $each: { content: true, $onError: "catch" } },
						},
					})
					return toolResult({
						personal: [],
						spaces: [
							{
								spaceId: space.$jazz.id,
								name: space.name,
								documents: space.documents.flatMap(document =>
									document?.$isLoaded && !document.deletedAt
										? [documentSummary(document, space.$jazz.id)]
										: [],
								),
							},
						],
					})
				}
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
				let available = (loaded.root.spaces ?? []).flatMap(space =>
					space?.$isLoaded ? [space] : [],
				)
				let sharedSpaceIds = new Set(available.map(space => space.$jazz.id))
				let personal = loaded.root.documents.flatMap(document =>
					document?.$isLoaded &&
					!document.deletedAt &&
					(!document.spaceId || !sharedSpaceIds.has(document.spaceId))
						? [documentSummary(document, undefined)]
						: [],
				)
				let spaces = available.map(space => ({
					spaceId: space.$jazz.id,
					name: space.name,
					documents: space.documents.flatMap(document =>
						document?.$isLoaded && !document.deletedAt
							? [documentSummary(document, space.$jazz.id)]
							: [],
					),
				}))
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
				"Create a document in a writable space by name or ID, or in personal by default.",
			inputSchema: z.object({
				space: spaceFilter,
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
		async ({ space: ref, spaceId, content }) =>
			withUser(credential, async (account, sync) => {
				if (isPersonalSpaceRef(ref) && spaceId !== undefined)
					return toolError("space and spaceId refer to different spaces")
				if (!spaceId && (ref === undefined || isPersonalSpaceRef(ref))) {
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
								$each: { $onError: "catch" },
							},
						},
					},
				})
				let available = (loaded.root.spaces ?? []).flatMap(space =>
					space?.$isLoaded ? [space] : [],
				)
				if (ref !== undefined) {
					let result = resolveSpaceByRef(available, ref)
					if (result.status === "ambiguous")
						return toolError(formatAmbiguousSpace(result.matches))
					if (result.status === "not_found") return toolError("Space not found")
					if (spaceId !== undefined && spaceId !== result.space.$jazz.id)
						return toolError("space and spaceId refer to different spaces")
					spaceId = result.space.$jazz.id
				}
				if (!spaceId || !available.some(space => space.$jazz.id === spaceId))
					throw new Error("Space not found")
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

function isPersonalSpaceRef(ref: string | undefined): boolean {
	return ref !== undefined && ref.trim().toLowerCase() === "personal"
}
