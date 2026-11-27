/**
 * Layer boundaries: which module may depend on which.
 *
 * The rules below are deliberately TIGHT - they allow exactly the edges that
 * exist today, each of which was reviewed when this suite was written. Adding
 * a cross-layer dependency therefore fails this suite and forces a conscious
 * decision ("is this the right layer, or should the code move?") instead of
 * letting the structure erode one convenient import at a time.
 *
 * The shape being protected, bottom to top:
 *
 *   shared/     leaf utilities, depend on nothing
 *   analytics/  pure analysis, depend only on each other
 *   session/    state + report assembly, on analytics and shared
 *   persist/    SQLite behind a worker thread, on session/shared
 *   server/     host-free building blocks the server entry wires together
 *   dashboard/  presentation, on the WIRE CONTRACT only (types.ts) - never on
 *               server internals, so the TUI cannot grow a hidden coupling
 *   types.ts    the contract; borrows domain types (type-only)
 *   rpc.ts      the schema; dependency-free apart from the error vocabulary
 *   index.ts / tui.tsx   wiring only
 */
import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { isBuiltin } from "node:module"
import { REPO_ROOT, SRC_DIR, buildGraph, findCycles, isUnder, listSourceFiles, rel } from "../support/module-graph.ts"

type Layer = "shared" | "analytics" | "session" | "persist" | "server" | "dashboard" | "types.ts" | "rpc.ts" | "index.ts" | "tui.tsx"

const ENTRIES = new Set(["src/index.ts", "src/tui.tsx", "src/rpc.ts", "src/types.ts"])

/** The layer a src file belongs to. Entry and contract files are their own layer. */
function layerOf(file: string): Layer {
  const r = rel(file)
  if (ENTRIES.has(r)) return r.slice("src/".length) as Layer
  const match = r.match(/^src\/([^/]+)\//)
  assert.ok(match, `${r} is not inside a layer directory`)
  return match[1]! as Layer
}

/** Every allowed layer -> layer dependency. Anything not listed is forbidden. */
const ALLOWED: Record<Layer, readonly Layer[]> = {
  shared: [],
  analytics: ["analytics"],
  session: ["shared", "analytics", "session", "types.ts"],
  persist: ["persist", "session", "shared", "types.ts"],
  server: ["analytics", "persist", "server", "session", "shared", "types.ts"],
  dashboard: ["dashboard", "types.ts"],
  "types.ts": ["analytics", "session"],
  "rpc.ts": ["shared"],
  "index.ts": ["analytics", "persist", "rpc.ts", "server", "session", "shared", "types.ts"],
  "tui.tsx": ["dashboard", "rpc.ts", "types.ts"],
}

const srcFiles = listSourceFiles(SRC_DIR)
const graph = buildGraph(srcFiles)
const inSrc = (file: string) => isUnder(file, SRC_DIR)

function describeEdge(from: string, specifier: string, target?: string): string {
  return `${rel(from)} -> "${specifier}"${target ? ` (${rel(target)})` : ""}`
}

test("every src -> src dependency is an allowed layer edge", () => {
  const violations: string[] = []
  for (const { from, import: item } of graph.edges) {
    if (item.target === undefined || !inSrc(item.target)) continue
    const source = layerOf(from)
    const target = layerOf(item.target)
    if (!ALLOWED[source].includes(target)) violations.push(`${source} -> ${target}: ${describeEdge(from, item.specifier, item.target)}`)
  }
  assert.deepEqual(
    violations,
    [],
    `cross-layer dependencies that the layering rules do not allow (see ALLOWED in this file):\n  ${violations.join("\n  ")}`,
  )
})

test("the dashboard (TUI side) depends on the wire contract only - never on server internals", () => {
  // Stated separately because it is the rule most easily broken by a "convenient"
  // import of an analytics or session type into a view model.
  const leaks = graph.edges
    .filter(({ from, import: item }) => layerOf(from) === "dashboard" && item.target !== undefined && inSrc(item.target) && !["dashboard", "types.ts"].includes(layerOf(item.target)))
    .map(({ from, import: item }) => describeEdge(from, item.specifier, item.target))
  assert.deepEqual(leaks, [], "dashboard modules must consume the contract (src/types.ts), not server-side modules")
})

test("the contract (types.ts) exports types only and imports nothing at runtime", () => {
  const source = readFileSync(path.join(SRC_DIR, "types.ts"), "utf8")
  const runtimeExports = source.match(/^export (?:const|let|var|function|class|enum)\b.*$/gm) ?? []
  assert.deepEqual(runtimeExports, [], "src/types.ts must stay types-only: a runtime value here turns a free type dependency into a real module load")
  const runtimeImports = graph.edges.filter(({ from, import: item }) => rel(from) === "src/types.ts" && !item.typeOnly).map(({ import: item }) => item.specifier)
  assert.deepEqual(runtimeImports, [], "src/types.ts must not import anything at runtime")
})

test("the RPC contract is dependency-free apart from the SDK's schema builder and the error vocabulary", () => {
  const imports = graph.edges.filter(({ from }) => rel(from) === "src/rpc.ts")
  const runtime = imports.filter(({ import: item }) => !item.typeOnly).map(({ import: item }) => (item.target ? rel(item.target) : item.specifier))
  assert.deepEqual(runtime.sort(), ["@opencode/plugin/rpc", "src/shared/error-codes.ts"])
})

test("pure modules import nothing but their own code: no builtins, no SDK, no UI runtime", () => {
  // Modules allowed to touch the outside world, each with its exact allowance.
  const BUILTIN_ALLOWANCE: Record<string, readonly string[]> = {
    "src/persist/manager.ts": ["node:worker_threads", "node:os", "node:path", "node:url"],
    "src/persist/worker.ts": ["node:fs", "node:path", "node:worker_threads", "bun:sqlite", "node:sqlite"],
    "src/persist/worker-core.ts": ["node:zlib"],
  }
  const SDK_ALLOWANCE: Record<string, readonly string[]> = {
    "src/index.ts": ["@opencode/plugin"],
    "src/rpc.ts": ["@opencode/plugin/rpc"],
    "src/tui.tsx": ["@opencode/plugin/tui"],
  }
  const UI_RUNTIME_ALLOWANCE: Record<string, readonly string[]> = {
    "src/dashboard/shell.tsx": ["@opentui/core", "@opentui/solid", "solid-js"],
    "src/dashboard/session-dashboard.tsx": ["@opentui/core", "@opentui/solid", "solid-js"],
    "src/dashboard/all-sessions-dashboard.tsx": ["@opentui/core", "@opentui/solid", "solid-js"],
    // The palette converts the host theme's RGBA values; the only pure module
    // that needs a runtime from OpenTUI.
    "src/dashboard/palette.ts": ["@opentui/core"],
  }
  const allow = (table: Record<string, readonly string[]>, file: string, specifier: string) => (table[rel(file)] ?? []).includes(specifier)

  const violations: string[] = []
  for (const { from, import: item } of graph.edges) {
    if (item.typeOnly) continue // erased at runtime
    const external = item.target === undefined
    if (!external) continue
    const isBareBuiltin = isBuiltin(item.specifier) || item.specifier.startsWith("bun:")
    if (isBareBuiltin && !allow(BUILTIN_ALLOWANCE, from, item.specifier)) violations.push(`builtin import outside the I/O modules: ${describeEdge(from, item.specifier)}`)
    else if (item.specifier.startsWith("@opencode/") && !allow(SDK_ALLOWANCE, from, item.specifier)) violations.push(`SDK import outside the entry points: ${describeEdge(from, item.specifier)}`)
    else if ((item.specifier.startsWith("@opentui/") || item.specifier === "solid-js") && !allow(UI_RUNTIME_ALLOWANCE, from, item.specifier)) violations.push(`UI runtime import in a pure module: ${describeEdge(from, item.specifier)}`)
    else if (!isBareBuiltin && !item.specifier.startsWith("@opencode/") && !(item.specifier.startsWith("@opentui/") || item.specifier === "solid-js")) violations.push(`undeclared external dependency: ${describeEdge(from, item.specifier)}`)
  }
  assert.deepEqual(violations, [], `pure modules must stay host-free and I/O-free:\n  ${violations.join("\n  ")}`)
})

test("src has no runtime import cycles", () => {
  const cycles = findCycles(graph, "runtime", inSrc)
  assert.deepEqual(cycles, [], `import cycles entangle modules and break tree-shaking and reasoning:\n  ${cycles.map(cycle => cycle.map(rel).join(" -> ")).join("\n  ")}`)
})

test("every relative import in src resolves to an existing file inside src/", () => {
  // src must be self-contained: it never reaches out to the root entries or to
  // test/ and scripts/, and a typo'd path fails here instead of at load time.
  const broken = graph.edges
    .filter(({ import: item }) => item.target !== undefined)
    .filter(({ import: item }) => !existsSync(item.target!) || !inSrc(item.target!))
    .map(({ from, import: item }) => describeEdge(from, item.specifier, item.target))
  assert.deepEqual(broken, [], "relative imports under src/ must resolve to files under src/")
})

test("the entry modules are leaves: no other src module imports them", () => {
  // index.ts / tui.tsx wire the host to the layers. If a layer module could
  // import them, logic would flow back into the entries and the dependency
  // graph would grow cycles back to the roots.
  const entries = ["src/index.ts", "src/tui.tsx"] as const
  const backEdges = graph.edges
    .filter(({ import: item }) => item.target !== undefined && (entries as readonly string[]).includes(rel(item.target)))
    .map(({ from, import: item }) => describeEdge(from, item.specifier, item.target))
  assert.deepEqual(backEdges, [], "src/index.ts and src/tui.tsx are entry points and must not be imported by other modules")
})

test("test support modules are all used (no dead helpers)", () => {
  const supportDir = path.join(REPO_ROOT, "test", "support")
  const users = buildGraph([...listSourceFiles(path.join(REPO_ROOT, "test")), ...listSourceFiles(path.join(REPO_ROOT, "scripts"))])
  const dead = listSourceFiles(supportDir)
    .filter(file => !file.endsWith(".d.ts"))
    .filter(file => !users.edges.some(({ from, import: item }) => item.target === file && !isUnder(from, supportDir)))
    .map(rel)
  assert.deepEqual(dead, [], "unused test/support modules should be deleted")
})
