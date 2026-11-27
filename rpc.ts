/**
 * Package subpath `./rpc`: the typed RPC contract shared by the server plugin
 * and the TUI.
 *
 * THIS FILE MUST STAY AT THE PACKAGE ROOT. It is a pure re-export; the
 * contract lives in src/rpc.ts.
 *
 * The OpenCode loader resolves a local-path install's RPC entry as
 * `<directory>/rpc` - a FILE path, not a package subpath - so package.json
 * `exports` alone cannot redirect it. See index.ts.
 */
export * from "./src/rpc.ts"
