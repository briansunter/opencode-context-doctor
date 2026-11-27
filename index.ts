/**
 * Package entry: the OpenCode V2 server plugin.
 *
 * THIS FILE MUST STAY AT THE PACKAGE ROOT. It is a pure re-export; the plugin
 * lives in src/index.ts.
 *
 * Why it cannot simply move into src/ with `exports` pointing at it: the
 * OpenCode loader resolves a local-path install (`"plugins": ["/abs/path"]`)
 * as `<directory>/index` - a FILE path, not a package name - so package.json
 * `exports` is never consulted for it. Newer hosts (2.3+) fall back to
 * name-based resolution when the package declares `name` + `exports`, but the
 * 2.0.x hosts this plugin targets do not, and local-path installation is the
 * documented, verified route.
 *
 * test/architecture/entry-resolution.test.ts replays both host algorithms
 * against this repository and fails if an entry stops resolving.
 */
export { default } from "./src/index.ts"
export * from "./src/index.ts"
