import { defineConfig, envField } from "astro/config"
import react from "@astrojs/react"
import vercel from "@astrojs/vercel"
import cloudflare from "@astrojs/cloudflare"
import babel from "@rolldown/plugin-babel"
import { reactCompilerPreset } from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { tanstackRouter } from "@tanstack/router-plugin/vite"
import { clientOutputPWA } from "./scripts/client-output-pwa"
import { criticalAppPreload } from "./scripts/critical-app-preload"

export default defineConfig({
	site: "https://www.alkalye.com",
	adapter:
		process.env.ASTRO_ADAPTER === "cloudflare"
			? cloudflare({
					imageService: "compile",
					prerenderEnvironment: "node",
				})
			: vercel(),
	security: { checkOrigin: false },
	session: false,
	compressHTML: true,
	devToolbar: { enabled: false },
	// Omny currently renders its provider privacy links relative to the host site.
	redirects: {
		"/legal/privacy": {
			destination: "https://my.syntwin.ai/legal/privacy",
			status: 302,
		},
		"/de/legal/privacy": {
			destination: "https://my.syntwin.ai/de/legal/privacy",
			status: 302,
		},
	},
	i18n: {
		locales: ["en", "de"],
		defaultLocale: "en",
		routing: { prefixDefaultLocale: false },
	},
	vite: {
		server: { allowedHosts: getWorkAllowedHosts() },
		build: {
			// Vite's default browsers. Astro targets only the newest ones, which
			// strips prefixes that Safari before 18 needs, like backdrop-filter.
			cssTarget: [
				"chrome111",
				"edge111",
				"firefox114",
				"safari16.4",
				"ios16.4",
			],
		},
		plugins: [
			tanstackRouter({
				target: "react",
				routesDirectory: "./src/app/routes",
				generatedRouteTree: "./src/app/routeTree.gen.ts",
			}),
			babel({ presets: [reactCompilerPreset()] }),
			tailwindcss(),
		],
		resolve: {
			dedupe: [
				"prosemirror-model",
				"prosemirror-state",
				"prosemirror-transform",
				"prosemirror-view",
			],
			alias: {
				"@": new URL("./src", import.meta.url).pathname,
				"#app": new URL("./src/app", import.meta.url).pathname,
				"#www": new URL("./src/www", import.meta.url).pathname,
			},
		},
	},
	integrations: [
		criticalAppPreload(),
		react(),
		clientOutputPWA({
			registerType: "prompt",
			includeManifestIcons: false,
			manifest: {
				id: "/app/",
				name: "Alkalye",
				short_name: "Alkalye",
				description:
					"A beautiful markdown editor, on the web. E2E encrypted, realtime collaboration and sync, great on desktop and mobile.",
				start_url: "/app/",
				display: "standalone",
				background_color: "#ffffff",
				theme_color: "#000000",
				orientation: "portrait-primary",
				scope: "/app/",
				lang: "en",
				icons: [
					{
						src: "/icons/alkalye-icon.png",
						sizes: "512x512",
						type: "image/png",
					},
					{
						src: "/icons/alkalye-icon.png",
						sizes: "512x512",
						type: "image/png",
						purpose: "maskable",
					},
				],
				file_handlers: [
					{
						action: "/app/local",
						accept: {
							"text/markdown": [".md", ".markdown"],
							"text/plain": [".txt"],
						},
					},
				],
			},
			maximumFileSizeToCacheInBytes: 5.5 * 1024 * 1024,
			generateSW: {
				globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2,woff,ttf}"],
				// The update prompt links to /changelog, so it must always come
				// from the network: a precached copy would describe the build
				// the reader is already running.
				// Passing globIgnores replaces workbox's default, which must be
				// kept or every node_modules file is swept into the precache.
				globIgnores: ["**/node_modules/**/*", "**/changelog/index.html"],
				cleanupOutdatedCaches: true,
				navigateFallback: "app",
				navigateFallbackAllowlist: [/^\/app(?:\/.*)?(?:\?.*)?$/],
			},
		}),
	],
	env: {
		schema: {
			PUBLIC_SYNTWIN_ENABLED: envField.boolean({
				context: "client",
				access: "public",
				default: true,
			}),
			PUBLIC_SYNTWIN_ROOM_ID: envField.string({
				context: "client",
				access: "public",
				optional: true,
			}),
			PUBLIC_JAZZ_SYNC_SERVER: envField.string({
				context: "client",
				access: "public",
			}),
			PUBLIC_TLDRAW_LICENSE_KEY: envField.string({
				context: "client",
				access: "public",
				optional: true,
			}),
			ALKALYE_MCP_BASE_URL: envField.string({
				context: "server",
				access: "secret",
			}),
			ALKALYE_MCP_TOKEN_KEY: envField.string({
				context: "server",
				access: "secret",
			}),
			ALKALYE_OPENAI_APPS_CHALLENGE: envField.string({
				context: "server",
				access: "secret",
				optional: true,
			}),
		},
	},
})

// `work up --tailscale` serves dev over a tailnet host that Vite rejects by default
function getWorkAllowedHosts(): string[] {
	let workUrl = process.env.WORK_WEB_URL
	return workUrl ? [new URL(workUrl).hostname] : []
}
