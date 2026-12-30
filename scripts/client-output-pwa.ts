import { pathToFileURL } from "node:url"
import { AstroPWAIntegration } from "@vite-pwa/astro"
import type { AstroIntegration } from "astro"

export { clientOutputPWA }

// @vite-pwa/astro writes the service worker to `outDir` unless output is
// "server". Our adapters only deploy the client directory, which Cloudflare
// moves while Vite resolves its config, so it has to be read from there.
function clientOutputPWA(
	options: Parameters<typeof AstroPWAIntegration>[0],
): AstroIntegration {
	let integration = AstroPWAIntegration(options)
	let setup = integration.hooks["astro:config:setup"]

	return {
		...integration,
		hooks: {
			...integration.hooks,
			"astro:config:setup": async context => {
				let config = { ...context.config }
				if (context.command === "build") {
					context.updateConfig({
						vite: {
							plugins: [
								{
									name: "client-output-pwa",
									enforce: "pre",
									configResolved({ environments }) {
										let { outDir } = environments.client.build
										config.outDir = pathToFileURL(`${outDir}/`)
									},
								},
							],
						},
					})
				}
				await setup?.({ ...context, config })
			},
		},
	}
}
