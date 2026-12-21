import {
	parseFrontmatter,
	setFrontmatterField,
} from "@/app/features/editor/lib/frontmatter"

export { setDocumentTitle }

function setDocumentTitle(content: string, title: string): string {
	let nextTitle = title.trim()
	if (!nextTitle) return content

	let { frontmatter, body } = parseFrontmatter(content)
	if (frontmatter && (frontmatter.title || !body))
		return setFrontmatterField(content, "title", nextTitle)

	let prefix = content.slice(0, content.length - body.length)
	let lines = body.split("\n")
	for (let index = 0; index < lines.length; index++) {
		let match = lines[index].match(/^(#{1,6}\s+)(.+)$/)
		if (match) {
			lines[index] = `${match[1]}${nextTitle}`
			return prefix + lines.join("\n")
		}
		if (lines[index].trim() && !lines[index].startsWith("---")) break
	}

	return prefix + `# ${nextTitle}\n\n${body}`.trimEnd()
}
