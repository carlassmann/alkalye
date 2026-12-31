import { createHash } from "node:crypto"
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server"
import { z } from "zod"
import {
	createPersonalDocument,
	deletePersonalDocument,
	getDocumentTitle,
	moveDocumentToSpace,
	replaceDocumentContent,
	syncDocumentMetadata,
} from "@/app/features/documents"
import { createSpace } from "@/schema"
import {
	appendText,
	createSpaceScopedDoc,
	DocumentToolError,
	loadDocuments,
	replaceText,
	resolveSpace,
	searchDocuments,
} from "@/cli/document-tools"
import {
	addCommentReply,
	createCommentThreadFromQuote,
	getCommentRange,
	getVisibleCommentThreads,
	reopenCommentThread,
	resolveCommentThread,
} from "@/app/features/comments"
import { setDocumentTitle } from "@/cli/document-title"
import { matchesDocument, readDocumentSummary } from "@/cli/document-discovery"
import { connectionCredentialsSchema } from "./credentials"
import { getMcpConfig } from "./config"
import { openUserAccount, runWithUserAccount } from "./jazz"
import { toolSecurityMetadata } from "./metadata"

export { createAlkalyeServer, mcpHandler }

let documentSummarySchema = z.object({
	documentId: z.string(),
	spaceId: z.string().optional(),
	title: z.string(),
	path: z.string().nullable(),
	tags: z.array(z.string()),
	pinned: z.boolean(),
	updatedAt: z.string(),
	revision: z.string(),
})
let spaceReference = z
	.string()
	.trim()
	.min(1)
	.describe("Space ID or unique space name.")
let spaceSchema = z.object({ spaceId: z.string(), name: z.string() })
let editInput = z.object({
	documentId: z.string(),
	expectedRevision: z.string(),
})
let editOutput = z.object({
	documentId: z.string(),
	revision: z.string(),
	updatedAt: z.string(),
	title: z.string(),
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
				"Act as the connected user. Read before editing and pass the returned revision. Folders, comma-separated tags and pinning are Markdown frontmatter fields: path, tags and pinned. Preserve unrelated fields. Use list_spaces for destinations; moving a document changes who can access it.",
		},
	)

	server.registerTool(
		"list_documents",
		{
			title: "List documents",
			description: "List the connected user’s documents and spaces.",
			inputSchema: z.object({
				path: z
					.string()
					.optional()
					.describe("Folder including its subfolders."),
				tag: z.string().optional().describe("Exact tag, ignoring case."),
				spaceId: spaceReference
					.nullable()
					.optional()
					.describe("ID or unique name, null for personal, omit for all."),
			}),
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
		async filter =>
			withUser(credential, async account => {
				let available = await userSpaces(account)
				let targets = filter.spaceId
					? [resolveSpace(available, filter.spaceId)]
					: available
				let personal: ReturnType<typeof documentSummary>[] = []
				if (!filter.spaceId) {
					let { root } = await account.$jazz.ensureLoaded({
						resolve: {
							root: {
								documents: { $each: { content: true, $onError: "catch" } },
							},
						},
					})
					let shared = new Set(available.map(space => space.$jazz.id))
					personal = root.documents
						.flatMap(doc =>
							doc?.$isLoaded &&
							!doc.deletedAt &&
							(!doc.spaceId || !shared.has(doc.spaceId))
								? [documentSummary(doc, undefined)]
								: [],
						)
						.filter(doc => matchesDocument(doc, filter))
				}
				let spaces =
					filter.spaceId === null
						? []
						: await Promise.all(
								targets.map(async space => {
									let { documents } = await space.$jazz.ensureLoaded({
										resolve: {
											documents: {
												$each: { content: true, $onError: "catch" },
											},
										},
									})
									let spaceId = space.$jazz.id
									return {
										spaceId,
										name: space.name,
										documents: documents
											.flatMap(doc =>
												doc?.$isLoaded && !doc.deletedAt
													? [documentSummary(doc, spaceId)]
													: [],
											)
											.filter(doc => matchesDocument(doc, filter)),
									}
								}),
							)
				return toolResult({ personal, spaces })
			}),
	)

	server.registerTool(
		"search_documents",
		{
			title: "Search documents",
			description:
				"Search active Markdown across personal documents and spaces, ignoring case. Returns the first matching line per document, up to 20 documents.",
			inputSchema: z.object({ query: z.string().trim().min(1) }),
			...toolMetadata(
				z.object({
					matches: z.array(
						z.object({
							documentId: z.string(),
							title: z.string(),
							line: z.number(),
							text: z.string(),
						}),
					),
				}),
			),
			annotations: readAnnotations(),
		},
		async ({ query }) =>
			withUser(credential, async account => {
				let results = await searchDocuments(account, query)
				return toolResult({
					matches: results.map(({ docId, ...match }) => ({
						documentId: docId,
						...match,
					})),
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
			...toolMetadata(documentSummarySchema.extend({ content: z.string() })),
			annotations: readAnnotations(),
		},
		async ({ documentId }) =>
			withUser(credential, async account => {
				let document = await findUserDocument(account, documentId)
				let content = document.content.toString()
				return toolResult({
					documentId,
					...readDocumentSummary(content),
					content,
					revision: documentRevision(content),
					updatedAt: document.updatedAt.toISOString(),
				})
			}),
	)

	function editDocument(
		{ documentId, expectedRevision }: z.infer<typeof editInput>,
		edit: (current: string) => string,
	) {
		return withUser(credential, async (account, sync) => {
			let document = await findUserDocument(account, documentId)
			requireWriteAccess(document.$jazz.owner, account.$jazz.id)
			let current = document.content.toString()
			if (documentRevision(current) !== expectedRevision) {
				return toolError(
					"Document changed since it was read. Read it again before editing.",
				)
			}
			let content = edit(current)
			if (current !== content) {
				if (!(await replaceDocumentContent(document, content))) {
					return toolError("Document is being edited. Try again shortly.")
				}
				document.$jazz.set("updatedAt", new Date())
				syncDocumentMetadata(document)
				await sync()
			}
			return toolResult({
				documentId,
				title: getDocumentTitle(content),
				revision: documentRevision(content),
				updatedAt: document.updatedAt.toISOString(),
			})
		})
	}

	server.registerTool(
		"update_document",
		{
			title: "Update document",
			description:
				"Replace a shared document only if its revision still matches the last read. Preserves anchored comments.",
			inputSchema: editInput.extend({ content: z.string() }),
			...toolMetadata(editOutput),
			annotations: writeAnnotations(true),
		},
		args => editDocument(args, () => args.content),
	)

	server.registerTool(
		"append_document",
		{
			title: "Append to document",
			description: "Append Markdown on a new line at the end of a document.",
			inputSchema: editInput.extend({ content: z.string().min(1) }),
			...toolMetadata(editOutput),
			annotations: writeAnnotations(false),
		},
		args => editDocument(args, current => appendText(current, args.content)),
	)

	server.registerTool(
		"replace_text",
		{
			title: "Replace text",
			description:
				"Replace one exact occurrence in the Markdown. Include enough context to make it unique.",
			inputSchema: editInput.extend({
				oldText: z.string().min(1),
				newText: z.string(),
			}),
			...toolMetadata(editOutput),
			annotations: writeAnnotations(true),
		},
		args =>
			editDocument(args, current =>
				replaceText(current, args.oldText, args.newText),
			),
	)

	server.registerTool(
		"create_document",
		{
			title: "Create document",
			description:
				"Create a personal document, or pass spaceId to create in one of the user’s spaces.",
			inputSchema: z.object({
				spaceId: spaceReference.optional(),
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
			annotations: writeAnnotations(false),
		},
		async ({ spaceId, content }) =>
			withUser(credential, async (account, sync) => {
				let space = spaceId
					? resolveSpace(await userSpaces(account), spaceId)
					: null
				let document = space
					? await createSpaceScopedDoc(account, space.$jazz.id, content)
					: await createPersonalDocument(account, content)
				await sync()
				return toolResult({
					documentId: document.$jazz.id,
					spaceId: space?.$jazz.id,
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
			inputSchema: editInput.extend({
				title: z.string().trim().min(1).max(200),
			}),
			...toolMetadata(editOutput),
			annotations: writeAnnotations(false),
		},
		args =>
			editDocument(args, current => setDocumentTitle(current, args.title)),
	)

	server.registerTool(
		"move_document",
		{
			title: "Move document",
			description:
				"Move a document you administer to a writable space or to personal (spaceId: null). This changes access for space members.",
			inputSchema: z.object({
				documentId: z.string(),
				spaceId: spaceReference.nullable(),
			}),
			...toolMetadata(
				z.object({ documentId: z.string(), spaceId: z.string().nullable() }),
			),
			annotations: writeAnnotations(true),
		},
		async ({ documentId, spaceId }) =>
			withUser(credential, async (account, sync) => {
				let document = await findUserDocument(account, documentId)
				let loaded = await account.$jazz.ensureLoaded({
					resolve: {
						root: {
							documents: true,
							spaces: { $each: { documents: true, $onError: "catch" } },
						},
					},
				})
				let spaces = (loaded.root.spaces ?? []).flatMap(space =>
					space?.$isLoaded ? [space] : [],
				)
				let target = spaceId === null ? null : resolveSpace(spaces, spaceId)
				await moveDocumentToSpace({
					doc: document,
					currentSpaceId: document.spaceId,
					destination: target
						? { id: target.$jazz.id, name: target.name }
						: null,
					me: loaded,
				})
				await sync()
				return toolResult({ documentId, spaceId: document.spaceId ?? null })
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
		"list_spaces",
		{
			title: "List spaces",
			description:
				"List the connected user's spaces and IDs without loading their documents.",
			inputSchema: z.object({}),
			...toolMetadata(z.object({ spaces: z.array(spaceSchema) })),
			annotations: readAnnotations(),
		},
		async () =>
			withUser(credential, async account => {
				let spaces = await userSpaces(account)
				return toolResult({
					spaces: spaces.map(space => ({
						spaceId: space.$jazz.id,
						name: space.name,
					})),
				})
			}),
	)

	server.registerTool(
		"create_space",
		{
			title: "Create space",
			description:
				"Create a space with a welcome document in the connected user's account.",
			inputSchema: z.object({ name: z.string().trim().min(1).max(100) }),
			...toolMetadata(spaceSchema),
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
				spaceId: spaceReference,
				name: z.string().trim().min(1).max(100),
			}),
			...toolMetadata(spaceSchema),
			annotations: writeAnnotations(false),
		},
		async ({ spaceId, name }) =>
			withUser(credential, async (account, sync) => {
				let space = resolveSpace(await userSpaces(account), spaceId)
				requireWriteAccess(space.$jazz.owner, account.$jazz.id)
				space.$jazz.set("name", name)
				space.$jazz.set("updatedAt", new Date())
				await sync()
				return toolResult({ spaceId: space.$jazz.id, name })
			}),
	)

	return server
}

async function withUser(
	credential: string | undefined,
	operation: (
		account: User,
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

type User = Awaited<ReturnType<typeof openUserAccount>>["account"]

async function userSpaces(account: User) {
	let loaded = await account.$jazz.ensureLoaded({
		resolve: { root: { spaces: { $each: { $onError: "catch" } } } },
	})
	return (loaded.root.spaces ?? []).flatMap(space =>
		space?.$isLoaded ? [space] : [],
	)
}

async function findUserDocument(account: User, documentId: string) {
	let documents = await loadDocuments(account)
	let reference = documents.find(document => document?.$jazz.id === documentId)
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
		...readDocumentSummary(content),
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
	if (error instanceof DocumentToolError) return true
	if (!(error instanceof Error)) return false
	let safeMessages = new Set([
		"You do not have write access",
		"Moving a document requires document admin access",
		"Source space changed",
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
