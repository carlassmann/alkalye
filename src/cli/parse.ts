import { ValidationError } from "@/cli/errors"

export { interpretEscapes, scopeFromOptions, parseScope, parseDocScope }

function interpretEscapes(value: string): string {
	return value
		.replace(/\\n/g, "\n")
		.replace(/\\t/g, "\t")
		.replace(/\\\\/g, "\\")
}

function scopeFromOptions(
	scope: string | undefined,
	space: string | undefined,
) {
	if (space === undefined) return scope
	if (scope !== undefined)
		throw new ValidationError({
			message: "Use either --space or --scope, not both",
		})
	let normalized = space.trim()
	return normalized.toLowerCase() === "personal"
		? "personal"
		: `space:${normalized}`
}

function parseScope(value: string | undefined) {
	if (!value || value === "personal") return { kind: "personal" as const }
	if (value === "all") return { kind: "all" as const }
	if (value.startsWith("space:")) {
		let spaceId = value.slice("space:".length)
		if (!spaceId) throw new ValidationError({ message: "Invalid scope" })
		return { kind: "space" as const, spaceId }
	}
	throw new ValidationError({
		message: "Scope must be personal, all, or space:<id-or-name>",
	})
}

function parseDocScope(value: string | undefined) {
	let scope = parseScope(value)
	if (scope.kind === "all") {
		throw new ValidationError({
			message: "Scope must be personal or space:<id-or-name>",
		})
	}
	return scope
}
