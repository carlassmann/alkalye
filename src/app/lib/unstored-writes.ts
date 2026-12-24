import type { Account } from "jazz-tools"
import { z } from "zod"

export { keepUnstoredWrites, restoreUnstoredWrites }

type LocalNode = Account["$jazz"]["localNode"]
type CoValueId = Parameters<LocalNode["getCoValue"]>[0]
type ContentMessage = Parameters<
	LocalNode["syncManager"]["handleNewContent"]
>[0]

let RESTORE_TIMEOUT_MS = 3_000

let contentMessagesSchema = z.array(z.custom<ContentMessage>(isContentMessage))

// Jazz writes to IndexedDB in several async steps, which a closing page never
// finishes. localStorage is synchronous, so it can hold the missing
// transactions until the next start.
function keepUnstoredWrites(account: Account) {
	let node = account.$jazz.localNode
	let key = `${keyPrefix(account)}${crypto.randomUUID()}`
	let unstoredIds = new Set<CoValueId>()
	let tracking = node.syncManager.trackDirtyCoValues()

	function keep() {
		for (let id of tracking.done()) unstoredIds.add(id)
		tracking = node.syncManager.trackDirtyCoValues()

		let messages: ContentMessage[] = []
		for (let id of unstoredIds) {
			let missing = readUnstoredContent(node, id)
			if (missing.length === 0) unstoredIds.delete(id)
			messages.push(...missing)
		}
		if (messages.length === 0) return

		let serialized = JSON.stringify(messages)
		try {
			localStorage.setItem(key, serialized)
		} catch (error) {
			console.warn("Could not keep unstored writes", error)
			return
		}
		void waitUntilStored(node, unstoredIds).then(() => {
			if (localStorage.getItem(key) === serialized) localStorage.removeItem(key)
		})
	}

	function keepWhenHidden() {
		if (document.visibilityState === "hidden") keep()
	}

	// Editors flush pending edits in earlier phases of these events, so the
	// transactions exist by the time these listeners run.
	window.addEventListener("pagehide", keep)
	window.addEventListener("visibilitychange", keepWhenHidden)
	return () => {
		tracking.done()
		window.removeEventListener("pagehide", keep)
		window.removeEventListener("visibilitychange", keepWhenHidden)
	}
}

// Must finish before anything edits these values: Jazz may reuse the previous
// session, and new transactions would take the place of the missing ones.
async function restoreUnstoredWrites(account: Account) {
	let keys = Object.keys(localStorage).filter(key =>
		key.startsWith(keyPrefix(account)),
	)
	if (keys.length === 0) return

	let timeout = new Promise<void>(resolve =>
		setTimeout(resolve, RESTORE_TIMEOUT_MS),
	)
	let restored = Promise.all(
		keys.map(key => restoreEntry(account.$jazz.localNode, key)),
	)
	await Promise.race([restored, timeout])
}

async function restoreEntry(node: LocalNode, key: string) {
	let messages = readEntry(key)
	try {
		for (let message of messages) {
			await loadFromStorage(node, message.id)
			node.syncManager.handleNewContent(message, "import")
		}
	} catch (error) {
		console.error("Could not restore unstored writes", error)
		return
	}
	let ids = new Set(messages.map(message => message.id))
	void waitUntilStored(node, ids).then(() => localStorage.removeItem(key))
}

function readEntry(key: string): ContentMessage[] {
	try {
		return contentMessagesSchema.parse(
			JSON.parse(localStorage.getItem(key) ?? "[]"),
		)
	} catch (error) {
		console.error("Could not read unstored writes", error)
		return []
	}
}

function readUnstoredContent(node: LocalNode, id: CoValueId) {
	let stored = node.storage?.getKnownState(id)
	if (!stored) return []
	return node.getCoValue(id).newContentSince(stored) ?? []
}

function loadFromStorage(node: LocalNode, id: CoValueId) {
	let coValue = node.getCoValue(id)
	if (coValue.isAvailable()) return
	return new Promise<void>(resolve => coValue.loadFromStorage(() => resolve()))
}

async function waitUntilStored(node: LocalNode, ids: Set<CoValueId>) {
	await Promise.all(
		Array.from(ids, id => node.syncManager.waitForStorageSync(id)),
	)
}

function keyPrefix(account: Account) {
	return `alkalye:unstored-writes:${account.$jazz.id}:`
}

function isContentMessage(value: unknown) {
	return (
		typeof value === "object" &&
		value !== null &&
		"action" in value &&
		value.action === "content" &&
		"id" in value &&
		typeof value.id === "string" &&
		"new" in value &&
		typeof value.new === "object" &&
		value.new !== null
	)
}
