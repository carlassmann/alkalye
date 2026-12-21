import { Client } from "@modelcontextprotocol/client"
import { InMemoryTransport } from "@modelcontextprotocol/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"
import {
	createJazzTestAccount,
	setActiveAccount,
	setupJazzTestSync,
} from "jazz-tools/testing"
import { createPersonalDocument } from "@/app/features/documents"
import { UserAccount, Document, createSpace } from "@/schema"

let jazzMocks = vi.hoisted(() => ({ runWithUserAccount: vi.fn() }))

vi.mock("./jazz", () => ({
	openUserAccount: vi.fn(),
	runWithUserAccount: jazzMocks.runWithUserAccount,
}))

vi.mock("./config", () => ({
	getMcpConfig() {
		return {
			baseUrl: new URL("https://www.alkalye.com"),
			syncServer: "wss://sync.example.com",
			tokens: { open: vi.fn().mockResolvedValue({ accountId: "agent" }) },
		}
	},
}))

let closeConnections: (() => Promise<void>) | undefined

afterEach(async () => {
	await closeConnections?.()
	closeConnections = undefined
})

describe("Alkalye MCP tool catalog", () => {
	it("rejects legacy HTTP protocol traffic", async () => {
		let { mcpHandler } = await import("./server")
		let response = await mcpHandler.fetch(
			new Request("https://www.alkalye.com/mcp", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: "Bearer test-token",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2025-03-26",
						capabilities: {},
						clientInfo: { name: "legacy-client", version: "1.0.0" },
					},
				}),
			}),
			{
				authInfo: {
					token: "credential",
					clientId: "https://chatgpt.com/client.json",
					scopes: ["alkalye"],
					resource: new URL("https://www.alkalye.com/mcp"),
				},
			},
		)

		expect(response.status).toBe(400)
		expect(await response.json()).toMatchObject({
			error: { code: -32022 },
		})
	})

	it("publishes review-ready schemas, auth, and safety annotations", async () => {
		let { createAlkalyeServer } = await import("./server")
		let server = createAlkalyeServer(undefined)
		let client = new Client({ name: "submission-qa", version: "1.0.0" })
		let [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair()
		await server.connect(serverTransport)
		await client.connect(clientTransport)
		closeConnections = async () => {
			await client.close()
			await server.close()
		}

		let { tools } = await client.listTools()

		expect(tools.map(tool => tool.name)).toEqual([
			"list_documents",
			"search_documents",
			"get_document",
			"update_document",
			"append_document",
			"patch_document",
			"create_document",
			"rename_document",
			"archive_document",
			"list_comments",
			"add_comment",
			"reply_to_comment",
			"set_comment_resolved",
			"rename_space",
		])
		expect(
			tools.find(tool => tool.name === "search_documents")?.annotations,
		).toMatchObject({ readOnlyHint: true, idempotentHint: true })
		for (let name of ["append_document", "patch_document"]) {
			expect(tools.find(tool => tool.name === name)?.annotations).toMatchObject(
				{ readOnlyHint: false, idempotentHint: false, destructiveHint: false },
			)
		}
		for (let tool of tools) {
			expect(tool.title).toBeTruthy()
			expect(tool.description).toBeTruthy()
			expect(tool.outputSchema).toMatchObject({ type: "object" })
			expect(tool.annotations).toEqual(
				expect.objectContaining({
					readOnlyHint: expect.any(Boolean),
					destructiveHint: expect.any(Boolean),
					openWorldHint: false,
				}),
			)
			expect(tool._meta).toEqual({
				securitySchemes: [{ type: "oauth2", scopes: ["alkalye"] }],
			})
		}
	})

	it("ranks matches, filters spaces and metadata, and excludes archived documents", async () => {
		let { client, account } = await connectedClient()
		let title = await createPersonalDocument(
			account,
			"---\npath: Work/Notes\ntags: Draft, Team\n---\n# Neptune",
		)
		let body = await createPersonalDocument(
			account,
			"# Orbit\n\nNeptune arrives",
		)
		let archived = await createPersonalDocument(account, "# Neptune archived")
		archived.$jazz.set("deletedAt", new Date())
		let loaded = await account.$jazz.ensureLoaded({
			resolve: { root: { documents: true, spaces: true } },
		})
		let space = createSpace("Team", loaded.root)
		body.$jazz.set("spaceId", space.$jazz.id)
		let team = await space.$jazz.ensureLoaded({ resolve: { documents: true } })
		team.documents.$jazz.push(body)
		async function search(args: Record<string, unknown>) {
			return client.callTool({ name: "search_documents", arguments: args })
		}
		expect((await search({ limit: 1 })).isError).toBe(true)
		expect(
			(await search({ query: "neptune" })).structuredContent,
		).toMatchObject({
			results: [
				{
					documentId: title.$jazz.id,
					title: "Neptune",
					path: "Work/Notes",
					tags: ["Draft", "Team"],
				},
				{
					documentId: body.$jazz.id,
					spaceId: space.$jazz.id,
					spaceName: "Team",
					matches: [{ line: 3, snippet: "Neptune arrives" }],
				},
			],
		})
		expect(
			(await search({ spaceId: "personal", query: "neptune" }))
				.structuredContent,
		).toMatchObject({ results: [{ documentId: title.$jazz.id }] })
		expect(
			(await search({ spaceId: space.$jazz.id, query: "neptune" }))
				.structuredContent,
		).toMatchObject({ results: [{ documentId: body.$jazz.id }] })
		expect(
			(await search({ tag: "draft", pathPrefix: "work/" })).structuredContent,
		).toMatchObject({ results: [{ documentId: title.$jazz.id }] })
		expect(
			(await search({ query: "neptune", tag: "other" })).structuredContent,
		).toEqual({ results: [] })
	})

	it("prunes search_documents by space and cached metadata before loading content and falls back for stale docs", async () => {
		let { client, account } = await connectedClient()
		let tagged = await createPersonalDocument(
			account,
			"---\npath: Work/Notes\ntags: Draft\n---\n# Neptune",
		)
		let otherPersonal = await createPersonalDocument(
			account,
			"---\npath: Personal\ntags: Other\n---\n# Unrelated\n\nNeptune",
		)
		let legacy = await createPersonalDocument(
			account,
			"---\npath: Work/Legacy\ntags: Draft\n---\n# Legacy\n\nNeptune",
		)
		legacy.$jazz.set("metadataUpdatedAt", undefined)
		legacy.$jazz.set("path", undefined)
		legacy.$jazz.set("tags", undefined)
		let loaded = await account.$jazz.ensureLoaded({
			resolve: { root: { documents: true, spaces: true } },
		})
		let space = createSpace("Team", loaded.root)
		let spaceDoc = await createPersonalDocument(
			account,
			"---\npath: Work/Team\ntags: Draft\n---\n# Team Note\n\nNeptune",
		)
		spaceDoc.$jazz.set("spaceId", space.$jazz.id)
		let team = await space.$jazz.ensureLoaded({ resolve: { documents: true } })
		team.documents.$jazz.push(spaceDoc)

		let contentLoads: string[] = []
		let proto = Object.getPrototypeOf(tagged.$jazz) as {
			ensureLoaded: (this: { id: string }, options: unknown) => Promise<unknown>
		}
		let originalEnsureLoaded = proto.ensureLoaded
		let protoSpy = vi.spyOn(proto, "ensureLoaded").mockImplementation(function (
			this: { id: string },
			options: unknown,
		) {
			if (
				typeof options === "object" &&
				options !== null &&
				"resolve" in options &&
				typeof options.resolve === "object" &&
				options.resolve !== null &&
				"content" in options.resolve
			) {
				contentLoads.push(this.id)
			}
			return originalEnsureLoaded.call(this, options)
		})
		let accountLoad = vi.spyOn(account.$jazz, "ensureLoaded")

		try {
			// Filter-only search: fresh docs skip content loading, legacy doc falls back.
			let metadataOnly = await client.callTool({
				name: "search_documents",
				arguments: { tag: "draft", pathPrefix: "work" },
			})
			expect(metadataOnly.structuredContent).toMatchObject({
				results: expect.arrayContaining([
					expect.objectContaining({ documentId: tagged.$jazz.id }),
					expect.objectContaining({ documentId: legacy.$jazz.id }),
					expect.objectContaining({ documentId: spaceDoc.$jazz.id }),
				]),
			})
			expect(contentLoads).toEqual([legacy.$jazz.id])

			// Scoped full-text search by spaceId never resolves root.documents.
			accountLoad.mockClear()
			contentLoads.length = 0
			let spaceScoped = await client.callTool({
				name: "search_documents",
				arguments: { spaceId: space.$jazz.id, query: "neptune" },
			})
			expect(accountLoad).toHaveBeenLastCalledWith({
				resolve: {
					root: {
						spaces: { $each: { $onError: "catch" } },
					},
				},
			})
			expect(spaceScoped.structuredContent).toMatchObject({
				results: [{ documentId: spaceDoc.$jazz.id }],
			})
			expect(new Set(contentLoads)).toEqual(
				new Set([...team.documents.values()].map(doc => doc?.$jazz.id)),
			)
			expect(contentLoads).not.toContain(tagged.$jazz.id)
			expect(contentLoads).not.toContain(otherPersonal.$jazz.id)
			expect(contentLoads).not.toContain(legacy.$jazz.id)

			// Personal search with tag filter skips spaces and non-matching personal docs.
			accountLoad.mockClear()
			contentLoads.length = 0
			let personalTagged = await client.callTool({
				name: "search_documents",
				arguments: { spaceId: "personal", tag: "draft", query: "neptune" },
			})
			expect(accountLoad).toHaveBeenLastCalledWith({
				resolve: {
					root: {
						documents: { $each: { $onError: "catch" } },
						spaces: { $each: { $onError: "catch" } },
					},
				},
			})
			expect(personalTagged.structuredContent).toMatchObject({
				results: expect.arrayContaining([
					expect.objectContaining({ documentId: tagged.$jazz.id }),
					expect.objectContaining({ documentId: legacy.$jazz.id }),
				]),
			})
			expect(new Set(contentLoads)).toEqual(
				new Set([tagged.$jazz.id, legacy.$jazz.id]),
			)
		} finally {
			accountLoad.mockRestore()
			protoSpy.mockRestore()
		}
	})

	it("appends and patches only at the requested revision and refreshes metadata", async () => {
		let { client, account } = await connectedClient()
		let doc = await createPersonalDocument(
			account,
			"# Draft\n## Plan\nitem\n## Log",
		)
		let documentId = doc.$jazz.id
		let revision = z.object({ revision: z.string() })
		async function edit(name: string, args: Record<string, unknown>) {
			return client.callTool({ name, arguments: { documentId, ...args } })
		}
		let end = await edit("append_document", { text: "item" })
		expect(doc.content.toString()).toBe("# Draft\n## Plan\nitem\n## Log\nitem")
		let first = revision.parse(end.structuredContent).revision
		let section = await edit("append_document", {
			heading: "Plan",
			text: "review",
			expectedRevision: first,
		})
		let expectedRevision = revision.parse(section.structuredContent).revision
		expect(doc.content.toString()).toBe(
			"# Draft\n## Plan\nitem\nreview\n## Log\nitem",
		)
		expect(
			(
				await edit("append_document", {
					text: "stale",
					expectedRevision: first,
				})
			).isError,
		).toBe(true)
		expect(
			(
				await edit("patch_document", {
					oldText: "Draft",
					newText: "stale",
					expectedRevision: first,
				})
			).isError,
		).toBe(true)
		for (let oldText of ["missing", "item"]) {
			expect(
				(
					await edit("patch_document", {
						oldText,
						newText: "bad",
						expectedRevision,
					})
				).isError,
			).toBe(true)
		}
		let renamed = await edit("patch_document", {
			oldText: "Draft",
			newText: "Final",
			expectedRevision,
		})
		expect(renamed.structuredContent).toMatchObject({
			documentId,
			replacements: 1,
			updatedAt: expect.any(String),
		})
		expect(doc.title).toBe("Final")
		let all = await edit("patch_document", {
			oldText: "item",
			newText: "done",
			replaceAll: true,
			expectedRevision: revision.parse(renamed.structuredContent).revision,
		})
		expect(all.structuredContent).toMatchObject({ replacements: 2 })
		expect(doc.content.toString()).toBe(
			"# Final\n## Plan\ndone\nreview\n## Log\ndone",
		)
	})

	it("uses the user’s Jazz permissions, hides archived documents, and creates personally", async () => {
		let { client, account } = await connectedClient()
		let active = await createPersonalDocument(account, "# Active\n\nHello")
		let archived = await createPersonalDocument(account, "# Archived")
		archived.$jazz.set("deletedAt", new Date())
		let spaceDocument = await createPersonalDocument(
			account,
			"# Space document",
		)
		let loaded = await account.$jazz.ensureLoaded({
			resolve: { root: { documents: true, spaces: true } },
		})
		let space = createSpace("Team", loaded.root)
		spaceDocument.$jazz.set("spaceId", space.$jazz.id)
		let loadedSpace = await space.$jazz.ensureLoaded({
			resolve: { documents: { $each: { content: true } } },
		})
		loadedSpace.documents.$jazz.push(spaceDocument)
		let listed = await client.callTool({
			name: "list_documents",
			arguments: {},
		})
		expect(listed.structuredContent).toMatchObject({
			personal: expect.arrayContaining([
				expect.objectContaining({
					documentId: active.$jazz.id,
					title: "Active",
				}),
			]),
		})
		expect(JSON.stringify(listed.structuredContent)).not.toContain(
			archived.$jazz.id,
		)
		expect(listed.structuredContent).toMatchObject({
			personal: expect.not.arrayContaining([
				expect.objectContaining({ documentId: spaceDocument.$jazz.id }),
			]),
			spaces: [
				expect.objectContaining({
					spaceId: space.$jazz.id,
					documents: expect.arrayContaining([
						expect.objectContaining({ documentId: spaceDocument.$jazz.id }),
					]),
				}),
			],
		})
		let read = await client.callTool({
			name: "get_document",
			arguments: { documentId: active.$jazz.id },
		})
		expect(read.structuredContent).toMatchObject({
			documentId: active.$jazz.id,
			content: "# Active\n\nHello",
		})
		let readResult = z
			.object({ revision: z.string() })
			.parse(read.structuredContent)
		let updated = await client.callTool({
			name: "update_document",
			arguments: {
				documentId: active.$jazz.id,
				content: "# Active\n\nUpdated by ChatGPT",
				expectedRevision: readResult.revision,
			},
		})
		expect(updated.isError).not.toBe(true)
		expect(active.content.toString()).toBe("# Active\n\nUpdated by ChatGPT")
		let archivedRead = await client.callTool({
			name: "get_document",
			arguments: { documentId: archived.$jazz.id },
		})
		expect(archivedRead.isError).toBe(true)

		let other = await createJazzTestAccount({ AccountSchema: UserAccount })
		setActiveAccount(other)
		let sharedWriter = await createPersonalDocument(other, "Writer content")
		let sharedReader = await createPersonalDocument(other, "Reader content")
		let privateDocument = await createPersonalDocument(other, "Private content")
		sharedWriter.$jazz.owner.addMember(account, "writer")
		sharedReader.$jazz.owner.addMember(account, "reader")
		setActiveAccount(account)
		let writer = await Document.load(sharedWriter.$jazz.id, {
			loadAs: account,
			resolve: { content: true },
		})
		let reader = await Document.load(sharedReader.$jazz.id, {
			loadAs: account,
			resolve: { content: true },
		})
		if (!writer.$isLoaded || !reader.$isLoaded)
			throw new Error("Shared documents unavailable")
		loaded.root.documents.$jazz.push(sharedWriter, sharedReader)
		expect(writer.$jazz.owner.myRole()).toBe("writer")
		let writerRead = await client.callTool({
			name: "get_document",
			arguments: { documentId: writer.$jazz.id },
		})
		let writerRevision = z
			.object({ revision: z.string() })
			.parse(writerRead.structuredContent).revision
		let writerUpdate = await client.callTool({
			name: "update_document",
			arguments: {
				documentId: writer.$jazz.id,
				content: "Updated as user",
				expectedRevision: writerRevision,
			},
		})
		expect(writerUpdate.isError).not.toBe(true)
		expect(writer.content.toString()).toBe("Updated as user")
		let readerRead = await client.callTool({
			name: "get_document",
			arguments: { documentId: reader.$jazz.id },
		})
		let readerRevision = z
			.object({ revision: z.string() })
			.parse(readerRead.structuredContent).revision
		let readerUpdate = await client.callTool({
			name: "update_document",
			arguments: {
				documentId: reader.$jazz.id,
				content: "Unauthorized change",
				expectedRevision: readerRevision,
			},
		})
		expect(readerUpdate.isError).toBe(true)
		for (let [name, args] of Object.entries({
			append_document: { text: "no" },
			patch_document: {
				oldText: "Reader",
				newText: "no",
				expectedRevision: readerRevision,
			},
		})) {
			let denied = await client.callTool({
				name,
				arguments: { documentId: reader.$jazz.id, ...args },
			})
			expect(denied.isError).toBe(true)
			expect(denied.content).toMatchObject([
				{ text: "You do not have write access" },
			])
		}
		expect(reader.content.toString()).toBe("Reader content")
		setActiveAccount(other)
		sharedWriter.$jazz.owner.addMember(account, "manager")
		setActiveAccount(account)
		let managerRead = await client.callTool({
			name: "get_document",
			arguments: { documentId: writer.$jazz.id },
		})
		let managerRevision = z
			.object({ revision: z.string() })
			.parse(managerRead.structuredContent).revision
		let managerUpdate = await client.callTool({
			name: "update_document",
			arguments: {
				documentId: writer.$jazz.id,
				content: "Updated as manager",
				expectedRevision: managerRevision,
			},
		})
		expect(managerUpdate.isError).not.toBe(true)
		expect(writer.content.toString()).toBe("Updated as manager")
		let writerArchive = await client.callTool({
			name: "archive_document",
			arguments: { documentId: writer.$jazz.id },
		})
		expect(writerArchive.isError).toBe(true)
		expect(writer.deletedAt).toBeUndefined()
		let privateRead = await client.callTool({
			name: "get_document",
			arguments: { documentId: privateDocument.$jazz.id },
		})
		expect(privateRead.isError).toBe(true)
		// The server has no global active account; creation must use its explicit user.
		setActiveAccount(other)
		let created = await client.callTool({
			name: "create_document",
			arguments: { content: "# Created personally" },
		})
		expect(created.isError).not.toBe(true)
		let createdId = z
			.object({ documentId: z.string() })
			.parse(created.structuredContent).documentId
		let createdDocument = await Document.load(createdId, { loadAs: account })
		if (!createdDocument.$isLoaded)
			throw new Error("Created document unavailable")
		expect(createdDocument.$jazz.owner.getRoleOf(account.$jazz.id)).toBe(
			"admin",
		)
		expect(
			createdDocument.$jazz.owner.getRoleOf(other.$jazz.id),
		).toBeUndefined()
		setActiveAccount(account)
	})
})

async function connectedClient() {
	await setupJazzTestSync()
	let account = await createJazzTestAccount({
		isCurrentActiveAccount: true,
		AccountSchema: UserAccount,
	})
	setActiveAccount(account)
	jazzMocks.runWithUserAccount.mockImplementation(
		async (
			_syncServer: string,
			_credentials: unknown,
			operation: (agent: {
				account: typeof account
				close(): Promise<void>
			}) => Promise<unknown>,
		) => operation({ account, async close() {} }),
	)
	let { createAlkalyeServer } = await import("./server")
	let server = createAlkalyeServer("credential")
	let client = new Client({ name: "integration-qa", version: "1.0.0" })
	let [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	closeConnections = async () => {
		await client.close()
		await server.close()
	}

	return { client, account }
}
