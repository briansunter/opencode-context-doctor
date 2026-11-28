/**
 * Entry-point resolution: the contract between this package and the OpenCode
 * plugin loader.
 *
 * The loader finds a plugin's three entry points with two different
 * algorithms, both transcribed below from the hosts themselves:
 *
 *  - 2.0.x (@opencode/plugin 2.0.30 dist/host.js): a local-path install is
 *    resolved as the FILE paths <dir>/index, <dir>/tui, <dir>/rpc. Package
 *    `exports` is never consulted for it.
 *  - 2.3.x (the resolver embedded in the installed 2.3.2 binary): a directory
 *    whose package.json declares `name` AND `exports` is promoted to
 *    name-based resolution, which goes through `exports`.
 *
 * Consequence: index.ts / tui.tsx / rpc.ts must exist at the package root as
 * re-export shims, and `exports` must stay correct too. Moving the entries
 * into src/ with only `exports` updated leaves all three unresolved on 2.0.x -
 * the legacy installation route. The modern TUI export uses a precompiled
 * bundle so that it also works from a GitHub-installed package in node_modules.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT, buildGraph, listSourceFiles, rel } from "../support/module-graph.ts"

const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { name?: unknown; exports?: Record<string, unknown> }

/** Module-not-found-class codes a host swallows before trying the next candidate. */
const SWALLOWED = ["ENOENT", "ENOTDIR", "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_UNSUPPORTED_DIR_IMPORT"]

type Entry = { readonly path: string | undefined; readonly specifier: string }

function firstResolution(candidates: readonly string[], directory: string): { path: string | undefined; specifier: string } {
  for (const specifier of candidates) {
    try {
      return { path: Bun.resolveSync(specifier, directory), specifier }
    } catch (error) {
      if (!SWALLOWED.includes(String((error as { code?: string }).code))) throw error
    }
  }
  return { path: undefined, specifier: candidates.join(" | ") }
}

/** OpenCode 2.0.x: a directory target resolves as file paths, never through `exports`. */
function resolveLikeOldHost(root: string): Record<"server" | "tui" | "rpc", Entry> {
  const entry = (subpaths: readonly string[]): Entry => firstResolution(subpaths.map(subpath => path.resolve(root, subpath || "index")), root)
  return { server: entry(["server", ""]), tui: entry(["tui"]), rpc: entry(["rpc"]) }
}

/** OpenCode 2.3.x: `name` + `exports` in package.json promote the directory to name-based resolution. */
function resolveLikeNewHost(root: string): Record<"server" | "tui" | "rpc", Entry> {
  const name = typeof pkg.name === "string" && pkg.exports !== undefined ? pkg.name : undefined
  const entry = (subpaths: readonly string[]): Entry =>
    firstResolution(
      subpaths.map(subpath => (name ? [name, subpath].filter(Boolean).join("/") : path.resolve(root, subpath || "index"))),
      root
    )
  return { server: entry(["server", ""]), tui: entry(["tui"]), rpc: entry(["rpc"]) }
}

const EXPECTED_ENTRIES: Record<"server" | "tui" | "rpc", string> = { server: "index.ts", tui: "tui.tsx", rpc: "rpc.ts" }

const PACKAGE_ENTRIES = { ...EXPECTED_ENTRIES, tui: "dist/tui.js" }

for (const [label, resolve, expected] of [["2.0.x (file paths)", resolveLikeOldHost, EXPECTED_ENTRIES], ["2.3.x (name + exports)", resolveLikeNewHost, PACKAGE_ENTRIES]] as const) {
  test(`OpenCode ${label}: server, tui and rpc entries resolve to the intended files`, () => {
    const resolved = resolve(REPO_ROOT)
    for (const kind of ["server", "tui", "rpc"] as const) {
      const entry = resolved[kind]
      assert.ok(entry.path, `${label}: the ${kind} entry did not resolve (tried ${entry.specifier})`)
      assert.equal(rel(entry.path!), expected[kind], `${label}: unexpected ${kind} entry`)
    }
  })
}

test("package.json declares what newer hosts require to resolve a directory install through exports", () => {
  assert.equal(typeof pkg.name, "string")
  assert.ok((pkg.name as string).length > 0)
  assert.deepEqual(Object.keys(pkg.exports ?? {}), [".", "./tui", "./rpc"])
  for (const [subpath, target] of Object.entries(pkg.exports ?? {}) as [string, unknown][]) {
    assert.equal(typeof target, "string", `exports["${subpath}"] must map to a single file`)
    assert.ok((target as string).startsWith("./"), `exports["${subpath}"] must stay inside the package`)
    assert.equal(rel(path.resolve(REPO_ROOT, target as string)), PACKAGE_ENTRIES[subpath === "." ? "server" : (subpath.slice(2) as "tui" | "rpc")])
  }
})

test("the root entries are pure re-export shims (all logic lives in src/)", () => {
  for (const expected of Object.values(EXPECTED_ENTRIES)) {
    const source = readFileSync(path.join(REPO_ROOT, expected), "utf8")
    const code = source
      .split("\n")
      .filter(line => !/^\s*(\/\/|\/\*|\*)|^\s*$/.test(line))
    assert.ok(code.length > 0, `${expected} must re-export something`)
    for (const line of code) {
      assert.match(line, /^export (\{ default \}|\*) from "\.\/src\/[^"]+\.tsx?"$/, `${expected} must only re-export from ./src/, found: ${line.trim()}`)
    }
  }
})

test("the entries load the way the host loads them: the resolved file's default export is the plugin", async () => {
  const server = (await import(path.join(REPO_ROOT, EXPECTED_ENTRIES.server))) as { default?: { id?: string; setup?: unknown } }
  assert.equal(typeof server.default?.setup, "function")
  assert.equal(server.default?.id, "context-doctor")

  const tui = (await import(path.join(REPO_ROOT, EXPECTED_ENTRIES.tui))) as { default?: { id?: string; setup?: unknown } }
  assert.equal(typeof tui.default?.setup, "function")
  assert.equal(tui.default?.id, "context-doctor.tui")

  const installedTui = (await import(path.join(REPO_ROOT, PACKAGE_ENTRIES.tui))) as typeof tui
  assert.equal(typeof installedTui.default?.setup, "function")
  assert.equal(installedTui.default?.id, "context-doctor.tui")

  const rpc = (await import(path.join(REPO_ROOT, EXPECTED_ENTRIES.rpc))) as { ContextDoctor?: { id?: string } }
  assert.equal(rpc.ContextDoctor?.id, "context-doctor")
})

test("every import reachable from an entry resolves: relative ones to repo files, bare ones to installed dependencies", () => {
  // OpenCode's hot-reload walker discovers a plugin's files by following the
  // entry's RELATIVE imports, so an absolute path or path alias would make part
  // of the plugin invisible to reloads - and a typo'd bare specifier would fail
  // to load in production even though it is never exercised by a unit test.
  const roots = Object.values(EXPECTED_ENTRIES).map(entry => path.join(REPO_ROOT, entry))
  const graph = buildGraph([...listSourceFiles(path.join(REPO_ROOT, "src")), ...roots])
  const reached = new Set<string>()
  const stack = [...roots]
  while (stack.length > 0) {
    const file = stack.pop()!
    if (reached.has(file)) continue
    reached.add(file)
    for (const next of graph.all.get(file) ?? []) stack.push(next)
  }
  assert.ok(reached.size > roots.length, "the entry graph must reach the implementation under src/")

  const problems: string[] = []
  for (const { from, import: item } of graph.edges) {
    if (!reached.has(from)) continue
    const specifier = item.specifier
    if (specifier.startsWith("/") || specifier.startsWith("file:")) {
      problems.push(`${rel(from)}: absolute import "${specifier}"`)
    } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (!existsSync(item.target!)) problems.push(`${rel(from)}: unresolved relative import "${specifier}" -> ${rel(item.target!)}`)
    } else {
      try {
        Bun.resolveSync(specifier, path.dirname(from))
      } catch {
        problems.push(`${rel(from)}: "${specifier}" does not resolve against the installed dependencies`)
      }
    }
  }
  assert.deepEqual(problems, [])
})
