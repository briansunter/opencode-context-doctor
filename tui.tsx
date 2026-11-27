/**
 * Package subpath `./tui`: the OpenCode V2 CLI (TUI) plugin.
 *
 * THIS FILE MUST STAY AT THE PACKAGE ROOT. It is a pure re-export; the plugin
 * lives in src/tui.tsx.
 *
 * The OpenCode loader resolves a local-path install's TUI entry as
 * `<directory>/tui` - a FILE path (tui.ts / tui.tsx), not a package subpath -
 * so package.json `exports` alone cannot redirect it. See index.ts.
 */
export { default } from "./src/tui.tsx"
export * from "./src/tui.tsx"
