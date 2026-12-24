import { test, expect, type Page } from "@playwright/test"
import { testIds } from "@/app/lib/test-ids"
import { waitForEditorBoot } from "./auth-helpers"
import { create, readById } from "./doc-helpers"

test.describe("edits survive an immediate reload without sync", () => {
	test.beforeEach(async ({ page }) => {
		await blockSync(page)
	})

	test("right after typing", async ({ page }) => {
		let doc = await create(page, { title: "Reload", body: "before" })

		await typeAtEnd(page, "\ntyped before reload")
		await page.reload()

		let { document } = await readById(page, { id: doc.id })
		expect(document.content).toBe(
			`${doc.document.content}\ntyped before reload`,
		)
	})

	test("right after switching documents", async ({ page }) => {
		let other = await create(page, { title: "Other", body: "other" })
		let doc = await create(page, { title: "Switch", body: "before" })

		await typeAtEnd(page, "\ntyped before switch")
		await page.locator(`[data-doc-id="${other.id}"] a`).dispatchEvent("click")
		await expect(editorContent(page)).toContainText("Other")
		await page.reload()

		let { document } = await readById(page, { id: doc.id })
		expect(document.content).toBe(
			`${doc.document.content}\ntyped before switch`,
		)
	})

	test("across repeated reloads", async ({ page }) => {
		let doc = await create(page, { title: "Repeat", body: "before" })

		for (let round of [1, 2, 3]) {
			await waitForEditorBoot(page, { path: `/app/doc/${doc.id}` })
			await typeAtEnd(page, `\nround ${round}`)
			await page.reload()
		}

		let { document } = await readById(page, { id: doc.id })
		expect(document.content).toBe(
			`${doc.document.content}\nround 1\nround 2\nround 3`,
		)
		await expect.poll(() => countRecoveryEntries(page)).toBe(0)
	})
})

async function blockSync(page: Page) {
	await page.routeWebSocket(
		url => !url.searchParams.has("token"),
		socket => socket.close(),
	)
}

async function typeAtEnd(page: Page, text: string) {
	let editor = editorContent(page)
	await editor.click()
	await editor.press("ControlOrMeta+End")
	await page.keyboard.insertText(text)
}

function editorContent(page: Page) {
	return page.getByTestId(testIds.doc.editor).locator(".cm-content")
}

function countRecoveryEntries(page: Page) {
	return page.evaluate(
		() =>
			Object.keys(localStorage).filter(key =>
				key.startsWith("alkalye:unstored-writes:"),
			).length,
	)
}
