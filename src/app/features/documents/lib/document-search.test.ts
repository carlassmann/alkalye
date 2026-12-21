import { describe, expect, it } from "vitest"
import { searchDocuments } from "./document-search"

let doc = {
	documentId: "one",
	title: "Planning",
	path: "Work/Notes",
	tags: ["Launch"],
	content: "First\n  checklist  \nFinal",
	updatedAt: "2026-01-01T00:00:00Z",
}

describe("searchDocuments", () => {
	it("requires every distinct term across fields and omits the body", () => {
		let results = searchDocuments([doc], {
			query: "  PLAN\twork launch\ncheck CHECK ",
		})
		expect(results).toMatchObject([
			{ documentId: "one", matches: [{ line: 2, snippet: "checklist" }] },
		])
		expect(results[0]).not.toHaveProperty("content")
		expect(searchDocuments([doc], { query: "plan missing" })).toEqual([])
	})
	it("ranks title above path and tags above body, then newest first", () => {
		let docs = [
			doc,
			{ ...doc, documentId: "body", tags: [], content: "Launch" },
			{
				...doc,
				documentId: "path",
				tags: [],
				path: "Launch",
				updatedAt: "2026-02-01T00:00:00Z",
			},
			{ ...doc, documentId: "title", title: "Launch" },
		]
		expect(
			searchDocuments(docs, { query: "launch" }).map(hit => hit.documentId),
		).toEqual(["title", "path", "one", "body"])
		expect(
			searchDocuments(docs, { query: "launch", limit: 1 })[0].documentId,
		).toBe("title")
	})
	it("combines scope, prefix and exact tag without requiring a query", () => {
		let docs = [
			doc,
			{ ...doc, documentId: "two", spaceId: "team" },
			{
				...doc,
				documentId: "sibling",
				path: "Workshop/Notes",
				spaceId: "team",
			},
			{ ...doc, path: null, spaceId: "team" },
		]
		expect(
			searchDocuments(docs, {
				spaceId: "team",
				pathPrefix: "/work/",
				tag: "LAUNCH",
			}),
		).toMatchObject([{ documentId: "two", matches: [] }])
		expect(
			searchDocuments(docs, { spaceId: "team", pathPrefix: "work/notes" }),
		).toMatchObject([{ documentId: "two" }])
		expect(
			searchDocuments(docs, { spaceId: "team", pathPrefix: "work/n" }),
		).toEqual([])
		expect(searchDocuments(docs, { spaceId: null })).toMatchObject([
			{ documentId: "one" },
		])
		expect(searchDocuments(docs, { tag: "laun" })).toEqual([])
	})
	it("bounds snippets around the first match and counts blank lines", () => {
		let content =
			"\n" +
			"x".repeat(220) +
			"Needle" +
			"y".repeat(220) +
			"\nneedle needle\nneedle\nneedle"
		let [hit] = searchDocuments([{ ...doc, content }], { query: "needle" })
		expect(hit.matches.map(match => match.line)).toEqual([2, 3, 4])
		expect(hit.matches[0].snippet).toContain("Needle")
		expect(hit.matches[0].snippet.length).toBeLessThanOrEqual(160)
	})
	it("defaults to 20 results and clamps both limits", () => {
		let docs = Array.from({ length: 110 }, (_, i) => ({
			...doc,
			documentId: String(i),
		}))
		expect(searchDocuments(docs, {})).toHaveLength(20)
		expect(searchDocuments(docs, { limit: 0 })).toHaveLength(1)
		expect(searchDocuments(docs, { limit: 101 })).toHaveLength(100)
	})
})
