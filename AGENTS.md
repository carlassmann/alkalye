# Agent Instructions

Offline-capable PWA built with Jazz (local-first sync), Astro, and React.

## Essentials

- **Bun** - use `bun install`, `bun add`, `bun run` (no npm/yarn)
- **Verify:** `bun run check` (lint, types, format, tests)
- **React Compiler** - never use `useMemo`, `useCallback`, `React.memo`
- **Never commit to `main`** - branch, open a PR, land it as a squash merge
- **Changelog** - every PR adds exactly one entry at the top of `public/changelog.json`, written for readers, carrying the next `id` and `"pr": <number>`. Published entries can be edited or removed later; never reuse an `id`. Describe what users can do or notice, not implementation details.
- **Signoff** - after the final push, run `bun run ci`. A PR is incomplete until its exact remote head has `signoff: success`; fix failures and rerun before reporting completion

## Architecture

- Aim for the same capabilities in the UI, CLI and MCP. Give application operations such as space management, sharing and moving between spaces explicit commands and tools backed by shared logic. For settings stored in Markdown, such as folders, tags and pinning, document the frontmatter conventions and use general editing tools. The UI can offer shortcuts.

- **Framework:** Astro 7 with React 19 integration
- **Routing:** Tanstack Router (auto-generated route tree)
- **Data:** Jazz (CoValues for documents, spaces, themes, presence)
- **Storage:** IndexedDB via idb-keyval + Jazz sync
- **PWA:** @vite-pwa/astro with offline caching and file handlers
- **Testing:** Vitest + happy-dom/jsdom

## Style

- High information density
- Top-down readability
- `let` over `const`, `function` over arrow for named functions
- No default exports
- No `any`, no type casts - fix types properly
- Comments explain WHY, not WHAT (prefer no comments)

## Detailed Guides

- [TypeScript](docs/typescript.md) - general coding style, types, tryCatch
- [React Components](docs/react-components.md) - handler factories, routes, forms
- [Jazz Patterns](docs/jazz.md) - CoValue types, queries
- [File Organization](docs/file-organization.md) - module structure, exports
- [Theme authoring](public/docs/theming-guide.md) - Markdown theme sources, styling hooks, templates, and validation

<!-- effect-solutions:start -->

## Effect Best Practices

**IMPORTANT:** Always consult effect-solutions before writing Effect code.

1. Run `effect-solutions list` to see available guides
2. Run `effect-solutions show <topic>...` for relevant patterns (supports multiple topics)
3. Search `.reference/effect/` for real implementations (run `effect-solutions setup` first)

Topics: quick-start, project-setup, tsconfig, basics, services-and-layers, data-modeling, error-handling, config, testing, cli.

Never guess at Effect patterns - check the guide first.

## Local Effect Source

The Effect repository is cloned to `.reference/effect/` for reference.
Use this to explore APIs, find usage examples, and understand implementation details when docs aren't enough.

<!-- effect-solutions:end -->
