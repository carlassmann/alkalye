import "jazz-tools/load-edge-wasm"
import { handle } from "@astrojs/cloudflare/handler"
import { configureIsolatedUserRuntimes } from "./mcp/jazz"
import { configureCloudflareMetadataFetch } from "./mcp/client-metadata"

configureIsolatedUserRuntimes()
configureCloudflareMetadataFetch(globalThis.fetch)

let fetchFromWorker: typeof handle = async (request, environment, context) => {
	let url = new URL(request.url)
	if (url.hostname === "alkalye.com") {
		url.hostname = "www.alkalye.com"
		return Response.redirect(url, 307)
	}
	if (
		url.pathname === "/legal/privacy" ||
		url.pathname === "/de/legal/privacy"
	) {
		return Response.redirect(
			new URL(url.pathname, "https://my.syntwin.ai"),
			302,
		)
	}
	if (
		/^\/(doc|spaces|settings)(\/.*)?$/.test(url.pathname) ||
		/^\/(welcome|new|local)$/.test(url.pathname) ||
		/^\/tutor\/[^/]+$/.test(url.pathname)
	) {
		url.pathname = `/app${url.pathname}`
		return Response.redirect(url, 308)
	}
	if (url.pathname === "/app" || url.pathname.startsWith("/app/")) {
		url.pathname = "/app/"
		return environment.ASSETS.fetch(url.href)
	}
	return handle(request, environment, context)
}

export default { fetch: fetchFromWorker }
