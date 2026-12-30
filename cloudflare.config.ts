import { bindings, defineConfig } from "cf/config"

// Vite builds default to mode "production", so the production Worker needs its
// own mode name. A plain `cf deploy` must only ever reach staging.
export default defineConfig(({ mode }) => ({
	accountId: "568edba45e81a5b744aecae456748db4",
	worker: {
		name: mode === "live" ? "alkalye" : "alkalye-migration",
		entrypoint: "./src/cloudflare.ts",
		compatibilityDate: "2026-11-25",
		compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
		workersDev: mode !== "live",
		previewUrls: false,
		assets: { runWorkerFirst: true },
		env: {
			ALKALYE_MCP_BASE_URL: bindings.secret(),
			ALKALYE_MCP_TOKEN_KEY: bindings.secret(),
		},
	},
}))
