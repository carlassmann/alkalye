import { Account, Group, co } from "jazz-tools"
import { Document } from "@/app/features/documents/lib/schema"
import { Space } from "./schema"
import { createSpaceDocument, type UserRoot } from "@/schema"
import { getSpaceWelcomeContent } from "@/app/features/onboarding/lib/welcome-content"

export { createSpace }

function createSpace(
	name: string,
	userRoot: co.loaded<typeof UserRoot, { spaces: true }>,
): co.loaded<typeof Space> {
	let account = userRoot.$jazz.loadedAs
	if (!(account instanceof Account)) throw new Error("Account required")
	let group = Group.create(account)
	let now = new Date()

	// Welcome doc is created without spaceId (space.$jazz.id isn't known yet);
	// it's set right after space creation below.
	let welcomeContent = getSpaceWelcomeContent(name)
	let welcomeDoc = createSpaceDocument(
		group,
		undefined,
		welcomeContent,
		account,
	)

	let space = Space.create(
		{
			name,
			documents: co.list(Document).create([welcomeDoc], group),
			createdAt: now,
			updatedAt: now,
		},
		group,
	)

	welcomeDoc.$jazz.set("spaceId", space.$jazz.id)

	if (!userRoot.spaces) {
		userRoot.$jazz.set(
			"spaces",
			co.list(Space).create([], userRoot.$jazz.owner),
		)
	}
	userRoot.spaces!.$jazz.push(space)

	return space
}
