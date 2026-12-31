import { describe, expect, test } from "vitest"
import { interpretEscapes, parseScope, parseDocScope } from "@/cli/parse"
import { ValidationError } from "@/cli/errors"
import { appendText, replaceText, resolveSpace } from "@/cli/document-tools"

describe("document tools", () => {
	test("preserves line endings and literal replacement text", () => {
		expect(appendText("a\r\nb", "c")).toBe("a\r\nb\r\nc")
		expect(appendText("a\n", "b")).toBe("a\nb")
		expect(replaceText("a.b", ".", "$&")).toBe("a$&b")
		expect(() => replaceText("aaa", "aa", "b")).toThrow("more than once")
		expect(() => replaceText("abc", "", "b")).toThrow("Provide text")
	})

	test("uses IDs before names and refuses ambiguous destinations", () => {
		let first = { $jazz: { id: "co_zA" }, name: "Team" }
		let second = { $jazz: { id: "co_zB" }, name: " team " }
		expect(resolveSpace([first, second], "co_zB")).toBe(second)
		expect(() => resolveSpace([first, second], "TEAM")).toThrow("co_zA, co_zB")
		expect(() => resolveSpace([first], "Missing")).toThrow("Space not found")
	})
})

describe("interpretEscapes", () => {
	test("converts \\n to newline", () => {
		expect(interpretEscapes("a\\nb")).toBe("a\nb")
	})

	test("converts \\t to tab", () => {
		expect(interpretEscapes("a\\tb")).toBe("a\tb")
	})

	test("converts \\\\ to backslash", () => {
		expect(interpretEscapes("a\\\\b")).toBe("a\\b")
	})

	test("handles multiple escapes", () => {
		expect(interpretEscapes("# Title\\n\\nBody\\n- item")).toBe(
			"# Title\n\nBody\n- item",
		)
	})

	test("passes through strings without escapes", () => {
		expect(interpretEscapes("hello world")).toBe("hello world")
	})

	test("handles empty string", () => {
		expect(interpretEscapes("")).toBe("")
	})
})

describe("parseScope", () => {
	test("defaults to personal", () => {
		expect(parseScope(undefined)).toEqual({ kind: "personal" })
	})

	test("parses 'personal' explicitly", () => {
		expect(parseScope("personal")).toEqual({ kind: "personal" })
	})

	test("parses 'all'", () => {
		expect(parseScope("all")).toEqual({ kind: "all" })
	})

	test("parses space scope", () => {
		expect(parseScope("space:co_xyz")).toEqual({
			kind: "space",
			spaceId: "co_xyz",
		})
	})

	test("rejects empty space id", () => {
		expect(() => parseScope("space:")).toThrow(ValidationError)
	})

	test("rejects invalid scope", () => {
		expect(() => parseScope("invalid")).toThrow(ValidationError)
	})
})

describe("parseDocScope", () => {
	test("defaults to personal", () => {
		expect(parseDocScope(undefined)).toEqual({ kind: "personal" })
	})

	test("parses space scope", () => {
		expect(parseDocScope("space:co_abc")).toEqual({
			kind: "space",
			spaceId: "co_abc",
		})
	})

	test("rejects 'all' (not valid for doc mutations)", () => {
		expect(() => parseDocScope("all")).toThrow(ValidationError)
	})
})
