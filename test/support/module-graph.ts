/**
 * Static module-graph scanner for the architecture tests.
 *
 * Uses Bun's own transpiler (the same API OpenCode's plugin hot-reload walker
 * uses) to find every import - static, `export … from`, and dynamic
 * `import("…")` - so the architecture rules are checked against what the
 * runtime would really load, not against a regex approximation of it.
 *
 * Bun's transpiler erases type-only imports, so `scan().imports` IS the
 * runtime dependency set. Type-only statements are collected separately so the
 * graph can answer both questions: "what loads at runtime" (purity, I/O,
 * cycles, packaging) and "what depends on what" (layering, orphans).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)))
export const SRC_DIR = join(REPO_ROOT, "src")
export const TEST_DIR = join(REPO_ROOT, "test")
export const SCRIPTS_DIR = join(REPO_ROOT, "scripts")

const SOURCE_EXT = /\.(ts|tsx|mts|cts)$/
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage"])

/** Every source file under `dir` (absolute paths, sorted), excluding type-declaration files. */
export function listSourceFiles(dir: string, options: { includeDeclarations?: boolean } = {}): string[] {
  const out: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(abs)
      } else if (SOURCE_EXT.test(entry.name) && (options.includeDeclarations || !entry.name.endsWith(".d.ts"))) out.push(abs)
    }
  }
  if (exists(dir)) walk(dir)
  return out.sort()
}

function exists(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

export function rel(path: string): string {
  return relative(REPO_ROOT, path).split(sep).join("/")
}

export interface ImportEdge {
  /** The specifier exactly as written. */
  readonly specifier: string
  readonly kind: "static" | "dynamic" | "require"
  /** True for `import type` / `export type` statements (erased at runtime). */
  readonly typeOnly: boolean
}

/**
 * `import type … from "x"` / `export type { … } from "x"` statements. Bun's
 * transpiler ERASES these, so they never appear in `scan().imports`; they are
 * matched separately because runtime rules must ignore them while layering and
 * orphan rules must still see the dependency.
 */
const TYPE_ONLY_IMPORT = /(?:^|\n)\s*(?:import|export)\s+type\s+[^"';]*?\s+from\s+["']([^"']+)["']/g

/** Every import in a source text: the runtime set (via Bun's transpiler) plus type-only statements. */
export function scanImports(source: string, file: string): ImportEdge[] {
  const transpiler = new Bun.Transpiler({ loader: file.endsWith("tsx") ? "tsx" : "ts" })
  const kindOf = (kind: string): ImportEdge["kind"] => (kind === "dynamic-import" ? "dynamic" : kind === "require-call" ? "require" : "static")
  // What the runtime really loads: static imports, re-exports, dynamic imports,
  // and require() calls - with type-only imports already elided by Bun.
  const runtime: ImportEdge[] = transpiler.scan(source).imports.map(item => ({ specifier: item.path, kind: kindOf(item.kind), typeOnly: false }))
  const runtimeKeys = new Set(runtime.map(item => `${item.kind}:${item.specifier}`))
  const typeOnly: ImportEdge[] = []
  for (const match of source.matchAll(TYPE_ONLY_IMPORT)) {
    const key = `static:${match[1]}`
    // Also imported as a value in the same file? Then it is a runtime dependency.
    if (!runtimeKeys.has(key) && !typeOnly.some(item => item.specifier === match[1])) {
      typeOnly.push({ specifier: match[1]!, kind: "static", typeOnly: true })
    }
  }
  return [...runtime, ...typeOnly]
}

export interface ResolvedImport extends ImportEdge {
  /** Absolute path for relative imports; undefined for packages and builtins. */
  readonly target?: string
}

export function resolveImports(source: string, file: string): ResolvedImport[] {
  return scanImports(source, file).map(item => {
    if (!item.specifier.startsWith(".") && !item.specifier.startsWith("/")) return item
    try {
      return { ...item, target: resolve(Bun.resolveSync(item.specifier, dirname(file))) }
    } catch {
      // Unresolvable relative import: surface it as a dangling target so tests fail loudly.
      return { ...item, target: resolve(dirname(file), item.specifier) }
    }
  })
}

export interface ModuleGraph {
  /** file -> its runtime (non-type-only) local imports */
  readonly runtime: Map<string, Set<string>>
  /** file -> every local import, type-only included */
  readonly all: Map<string, Set<string>>
  /** Every (file, resolved import) pair, for rule checks. */
  readonly edges: readonly { readonly from: string; readonly import: ResolvedImport }[]
  readonly files: readonly string[]
}

export function buildGraph(files: readonly string[]): ModuleGraph {
  const runtime = new Map<string, Set<string>>()
  const all = new Map<string, Set<string>>()
  const edges: { from: string; import: ResolvedImport }[] = []
  for (const file of files) {
    const source = readFileSync(file, "utf8")
    runtime.set(file, new Set())
    all.set(file, new Set())
    for (const item of resolveImports(source, file)) {
      edges.push({ from: file, import: item })
      if (item.target === undefined) continue
      all.get(file)!.add(item.target)
      if (!item.typeOnly) runtime.get(file)!.add(item.target)
    }
  }
  return { runtime, all, edges, files }
}

/** Files reachable from `roots` through the graph's `relation` ("runtime" or "all"). */
export function reachable(graph: ModuleGraph, roots: readonly string[], relation: "runtime" | "all" = "runtime"): Set<string> {
  const seen = new Set<string>()
  const stack = [...roots]
  while (stack.length > 0) {
    const file = stack.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const next of graph[relation].get(file) ?? []) stack.push(next)
  }
  return seen
}

/** Detects import cycles. Only considers files inside `within`. */
export function findCycles(graph: ModuleGraph, relation: "runtime" | "all" = "runtime", within?: (file: string) => boolean): string[][] {
  const cycles: string[][] = []
  const state = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (file: string) => {
    if (within && !within(file)) return
    state.set(file, 1)
    stack.push(file)
    for (const next of graph[relation].get(file) ?? []) {
      if (within && !within(next)) continue
      if (state.get(next) === 1) {
        cycles.push([...stack.slice(stack.indexOf(next)), next])
      } else if (!state.has(next)) visit(next)
    }
    stack.pop()
    state.set(file, 2)
  }
  for (const file of graph.files) if (!state.has(file)) visit(file)
  // The same cycle is found once from each member; rotate each so it starts at
  // its lexicographically smallest file, then de-duplicate.
  const unique = new Map<string, string[]>()
  for (const cycle of cycles) {
    const members = cycle.slice(0, -1)
    const smallest = members.reduce((a, b) => (a < b ? a : b))
    const start = members.indexOf(smallest)
    const rotated = [...members.slice(start), ...members.slice(0, start)]
    unique.set(rotated.join("\n"), rotated)
  }
  return [...unique.values()].sort((a, b) => a[0]!.localeCompare(b[0]!))
}

/** True when `path` is inside `dir` (or equals it). */
export function isUnder(path: string, dir: string): boolean {
  const r = relative(dir, path)
  return r === "" || (!r.startsWith("..") && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r))
}
