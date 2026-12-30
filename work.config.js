export default {
	project: "alkalye",
	worktrees: {
		dir: "../alkalye.worktrees",
		setup: "bun scripts/work-setup.ts",
	},
	commands: {
		sync: {
			run: 'bunx jazz-run sync --port "$PORT" --host "$HOST"',
			autoStart: true,
			route: true,
		},
		web: {
			// Without --ignore-lock, Astro detaches when an agent starts it and
			// `work` can no longer stop or restart the server.
			run: 'PUBLIC_JAZZ_SYNC_SERVER="$WORK_SYNC_WS_URL" astro dev --ignore-lock --port "$PORT" --host "$HOST"',
			autoStart: true,
			route: true,
		},
	},
}
