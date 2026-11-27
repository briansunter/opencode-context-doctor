/**
 * Package integrity: what ships must be everything the plugin loads at
 * runtime, and nothing else.
 *
 * `files` in package.json is a hand-maintained allow-list, and it had already
 * drifted before this suite existed: report.ts (imported by the server entry)
 * was never listed, so a pack that honours `files` produced a plugin that
 * could not load. These tests derive the answer instead of trusting the list.
 *
 * One dependency is invisible to import scanning and is therefore asserted
 * explicitly: the persistence manager starts its worker from a FILE PATH
 * relative to its own module (WORKER_FILENAME), not from an import.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { defaultWorkerPath, WORKER_FILENAME } from "../../src/persist/manager.ts"
import { REPO_ROOT, SRC_DIR, SCRIPTS_DIR, TEST_DIR, buildGraph, isUnder, listSourceFiles, reachable, rel } from "../support/module-graph.ts"

interface PackageManifest {
  files?: unknown
  exports?: unknown
  scripts?: Record<string, unknown>
}

const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as PackageManifest
const ENTRIES = ["index.ts", "tui.tsx", "rpc.ts"] as const
const entryPaths = ENTRIES.map(entry => path.join(REPO_ROOT, entry))

/** True when `relPath` (repo-relative, posix) is included by a `files` entry (a file or a directory prefix). */
function coveredBy(filesEntries: readonly string[], relPath: string): boolean {
  return filesEntries.some(entry => {
    const directory = entry.replace(/\/$/, "")
    return directory === "" || relPath === directory || relPath.startsWith(`${directory}/`)
  })
}

function packageFiles(): string[] {
  assert.ok(Array.isArray(pkg.files), "package.json must declare a files allow-list")
  return (pkg.files as unknown[]).map(entry => {
    assert.equal(typeof entry, "string", "files entries must be strings")
    return entry as string
  })
}

function workerEntry(): string {
  const worker = defaultWorkerPath()
  assert.ok(existsSync(worker), `the default worker path must exist: ${worker}`)
  return worker
}

/** The whole runtime closure: entries + worker, following every import under the repo. */
function runtimeClosure(): { graph: ReturnType<typeof buildGraph>; files: Set<string> } {
  const graph = buildGraph([...listSourceFiles(REPO_ROOT), ...entryPaths])
  const roots = [...entryPaths, workerEntry()]
  const files = [...reachable(graph, roots, "all")].filter(file => isUnder(file, REPO_ROOT) && !isUnder(file, path.join(REPO_ROOT, "node_modules")))
  return { graph, files: new Set(files.sort()) }
}

test("package.json ships every module the plugin loads at runtime", () => {
  const files = packageFiles()
  const { files: closure } = runtimeClosure()
  assert.ok(closure.size > 20, `the runtime closure looks too small (${closure.size} files); the graph walk is broken`)
  const unshipped = [...closure].filter(file => !coveredBy(files, rel(file))).map(rel)
  assert.deepEqual(unshipped, [], "files in the runtime closure that package.json `files` does not ship")
})

test("the worker is shipped and is a sibling of the manager that spawns it", () => {
  const worker = workerEntry()
  assert.equal(rel(worker), `src/persist/${WORKER_FILENAME}`)
  // Resolved RELATIVE TO THE MANAGER MODULE, so the two must move together.
  const manager = path.join(SRC_DIR, "persist", "manager.ts")
  assert.equal(path.dirname(worker), path.dirname(manager))
  assert.ok(coveredBy(packageFiles(), rel(worker)), "the worker entry must be shipped")
  assert.ok(runtimeClosure().files.has(worker), "the worker must be part of the runtime closure")
})

test("tests and development harnesses never ship and are never reachable from the entries", () => {
  const files = packageFiles()
  const { graph, files: closure } = runtimeClosure()
  const leaking = [...closure].filter(file => isUnder(file, TEST_DIR) || isUnder(file, SCRIPTS_DIR)).map(rel)
  assert.deepEqual(leaking, [], "the runtime closure reaches test/ or scripts/")

  const shippedDevPaths = files.filter(entry => {
    const abs = path.resolve(REPO_ROOT, entry)
    return isUnder(abs, TEST_DIR) || isUnder(abs, SCRIPTS_DIR)
  })
  assert.deepEqual(shippedDevPaths, [], "package.json `files` must not include test/ or scripts/")

  const offenders = graph.edges
    .filter(({ from, import: item }) => isUnder(from, SRC_DIR) && item.target !== undefined && (isUnder(item.target, TEST_DIR) || isUnder(item.target, SCRIPTS_DIR)))
    .map(({ from, import: item }) => `${rel(from)} -> ${item.specifier}`)
  assert.deepEqual(offenders, [], "src/ must not import from test/ or scripts/")
})

test("src/ contains production code only: no tests, benches, or harnesses", () => {
  const stray = listSourceFiles(SRC_DIR).filter(file => /\.(test|spec|bench)\./.test(path.basename(file))).map(rel)
  assert.deepEqual(stray, [], "test/bench files do not belong under src/")
  for (const dir of ["src/analytics", "src/session", "src/persist", "src/server", "src/dashboard", "src/shared"]) {
    assert.ok(existsSync(path.join(REPO_ROOT, dir)), `expected layer directory ${dir}/ to exist`)
    assert.ok(listSourceFiles(path.join(REPO_ROOT, dir)).length > 0, `layer directory ${dir}/ is empty and should be removed`)
  }
})

/**
 * Modules no entry reaches. Keeping one requires listing it here with a
 * reason, so dead code is a visible decision rather than an accident.
 */
const KNOWN_UNREACHED: Record<string, string> = {
  "src/dashboard/text-report.ts":
    "renderer-free plain-text rendering; exercised by scripts/smoke.ts and its own suite, not by the shipped TUI. Candidate for removal - owner's call.",
}

test("no orphan modules: every src file is reachable from an entry, or is a documented exception", () => {
  const { files: closure } = runtimeClosure()
  const all = listSourceFiles(SRC_DIR)
  const unreached = all.filter(file => !closure.has(file)).map(rel).sort()
  const known = Object.keys(KNOWN_UNREACHED).sort()
  assert.deepEqual(
    unreached,
    known,
    unreached.length > known.length
      ? "unreachable modules (no entry imports them): delete them or add them to KNOWN_UNREACHED with a reason"
      : "a KNOWN_UNREACHED entry is now reachable or gone: remove it from the list",
  )
  for (const file of known) assert.ok(KNOWN_UNREACHED[file]!.length > 20, `${file} needs a real reason`)
})

test("npm scripts point at files that exist and stay inside the repo", () => {
  const scripts = pkg.scripts ?? {}
  for (const [name, command] of Object.entries(scripts)) {
    assert.equal(typeof command, "string")
    for (const token of (command as string).match(/[\w./-]+\.(?:tsx|ts)/g) ?? []) {
      assert.ok(existsSync(path.resolve(REPO_ROOT, token)), `script "${name}" references a missing file: ${token}`)
    }
  }
  for (const required of ["test", "typecheck", "smoke"]) assert.ok(typeof scripts[required] === "string", `script "${required}" must exist`)
})

test("the lockfile is committed and the manifest has no private-path leaks", () => {
  assert.ok(existsSync(path.join(REPO_ROOT, "bun.lock")), "bun.lock must be committed (CI installs with --frozen-lockfile)")
  const manifest = readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
  assert.ok(!manifest.includes(REPO_ROOT), "package.json must not contain an absolute local path")
  assert.ok(!/"\/Volumes\/|"\/[A-Za-z]:\\/.test(manifest), "package.json must not contain a machine-specific path")
})
