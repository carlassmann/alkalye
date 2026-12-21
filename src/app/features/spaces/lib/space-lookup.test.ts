import { describe, expect, test } from "vitest"
import {
	resolveSpaceByRef,
	formatAmbiguousSpace,
	summarizeFolderTree,
} from "./space-lookup"

describe("resolveSpaceByRef", () => {
	let team = { $jazz: { id: "co_team" }, name: "Team" }
	let spaces = [{ $jazz: { id: "co_other" }, name: "co_team" }, team]

	test.each(["co_team", "Team", "  tEAm "])(
		"prefers exact IDs and accepts names (%s)",
		ref => {
			expect(resolveSpaceByRef(spaces, ref)).toEqual({
				status: "found",
				space: team,
			})
		},
	)

	test("reports all names and IDs even when one name matches exactly", () => {
		let result = resolveSpaceByRef(
			[team, { $jazz: { id: "co_two" }, name: " team " }],
			"Team",
		)
		expect(result.status).toBe("ambiguous")
		if (result.status !== "ambiguous")
			throw new Error("Expected ambiguous space")
		expect(result.matches).toEqual([
			{ name: "Team", spaceId: "co_team" },
			{ name: " team ", spaceId: "co_two" },
		])
		expect(formatAmbiguousSpace(result.matches)).toMatch(
			/Team.*co_team.*team.*co_two/,
		)
	})

	test("reports unknown references", () => {
		expect(resolveSpaceByRef(spaces, "Other")).toEqual({ status: "not_found" })
	})
})

test("normalizes folder paths and counts only direct documents in sorted order", () => {
	expect(
		summarizeFolderTree([
			{},
			{ path: "///" },
			{ path: "/work/sub/" },
			{ path: "ideas" },
			{ path: "work/sub" },
			{ path: "work" },
		]),
	).toEqual({
		documents: 6,
		rootDocuments: 2,
		folders: [
			{ path: "ideas", documents: 1 },
			{ path: "work", documents: 1 },
			{ path: "work/sub", documents: 2 },
		],
	})
	expect(summarizeFolderTree([])).toEqual({
		documents: 0,
		rootDocuments: 0,
		folders: [],
	})
})
