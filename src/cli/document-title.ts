import {
	parseFrontmatter,
	setFrontmatterField,
} from "@/app/features/editor/lib/frontmatter"

export { setDocumentTitle }

function setDocumentTitle(content: string, title: string): string {
	let nextTitle = title.trim().replace(/[\r\n]+/g, " ")
	if (!nextTitle) return content

	let { frontmatter, body } = parseFrontmatter(content)
	if (frontmatter && (frontmatter.title !== undefined || !body.trim())) {
		return setFrontmatterField(content, "title", nextTitle)
	}

	let prefix = content.slice(0, content.length - body.length)
	let heading = body.match(/^((?:[ \t]*\r?\n)*#{1,6}[ \t]+)[^\r\n]*/)
	if (heading) {
		return prefix + heading[1] + nextTitle + body.slice(heading[0].length)
	}

	let newline = content.includes("\r\n") ? "\r\n" : "\n"
	return prefix + `# ${nextTitle}` + (body ? newline + newline + body : "")
}
