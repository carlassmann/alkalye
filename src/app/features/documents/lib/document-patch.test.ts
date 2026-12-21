import { describe, it, expect } from "vitest"
import { appendDocumentContent, patchDocumentContent } from "./document-patch"

describe("appendDocumentContent", () => {
	it.each([
		["", "new", "new"],
		["old", "new", "old\nnew"],
		["old  \n", "new", "old  \nnew"],
		["old\n\n", "new\n", "old\n\nnew\n"],
		["old", "\nnew", "old\nnew"],
		["a\r\nb", "new", "a\r\nb\r\nnew"],
	])("preserves existing separators in %j", (current, text, content) => {
		expect(appendDocumentContent(current, text)).toEqual({ ok: true, content })
	})
	it.each(["## Next", "# Next"])(
		"includes nested headings and stops at %s",
		next => {
			let section = "# Title\n  ## Tasks ###\n### Detail\n- one\n"
			expect(
				appendDocumentContent(section + next, "- two", { heading: " tasks " }),
			).toEqual({ ok: true, content: section + "- two\n" + next })
		},
	)
	it("ignores comments in the document frontmatter", () => {
		let current = "---\ntags: project\n# Notes\n---\n# Notes"
		expect(
			appendDocumentContent(current, "done", { heading: "Notes" }),
		).toEqual({ ok: true, content: current + "\ndone" })
	})
	it("ignores fenced and indented code and invalid ATX headings", () => {
		let current =
			"~~~md\n# Notes\n~~~\n    # Notes\n####### Notes\n#Notes\n###### Notes\n```\n# Other\n```"
		expect(
			appendDocumentContent(current, "done", { heading: "notes" }),
		).toEqual({ ok: true, content: current + "\ndone" })
	})
	it("rejects missing and ambiguous headings even after a section ends", () => {
		expect(
			appendDocumentContent("# Other", "x", { heading: "Title" }),
		).toMatchObject({ ok: false, error: expect.stringMatching(/not found/) })
		expect(
			appendDocumentContent("## Title\n# Other\n### TITLE", "x", {
				heading: "title",
			}),
		).toMatchObject({ ok: false, error: expect.stringMatching(/ambiguous/) })
	})
})

describe("patchDocumentContent", () => {
	it("treats multiline search and replacement literally", () => {
		expect(
			patchDocumentContent("a.*\nb c", { oldText: ".*\nb", newText: "$&$1" }),
		).toEqual({ ok: true, content: "a$&$1 c", replacements: 1 })
	})
	it.each([
		["", /empty/],
		["Ab", /not found/],
		["ab", /more than once/],
		["aba", /more than once/],
	])("rejects %j", (oldText, error) => {
		expect(
			patchDocumentContent("ababa", { oldText, newText: "x" }),
		).toMatchObject({ ok: false, error: expect.stringMatching(error) })
	})
	it("deletes all non-overlapping matches", () => {
		expect(
			patchDocumentContent("aaaaa", {
				oldText: "aa",
				newText: "",
				replaceAll: true,
			}),
		).toEqual({ ok: true, content: "a", replacements: 2 })
	})
})
