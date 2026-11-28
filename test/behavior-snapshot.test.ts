/**
 * The behavior-snapshot tool (scripts/behavior-snapshot.ts) guards refactors by
 * diffing two captures, so the tool itself has to be trustworthy:
 *
 *  - two runs must produce byte-identical output, or a diff means nothing;
 *  - a capture must be non-trivial - it must really exercise persistence and
 *    hydration, not silently record an empty reload (an earlier throwaway
 *    version of this tool did exactly that: a clock anchored in the past made
 *    the retention sweep expire every row before hydration, and nothing failed);
 *  - it must refuse to "capture" a directory that is not a plugin checkout.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "./support/module-graph.ts"
import { removeDirectory, tempDirectory } from "./support/tmp.ts"

const SCRIPT = path.join(REPO_ROOT, "scripts", "behavior-snapshot.ts")

/** Runs the tool; `encoding: "utf8"` makes stdout/stderr strings and `status` the exit code. */
function capture(outFile: string, extra: readonly string[] = []) {
  return spawnSync("bun", [SCRIPT, outFile, ...extra], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 })
}

test("the snapshot is deterministic and non-trivial: two identical runs that really persist and hydrate", { timeout: 60_000 }, () => {
  const directory = tempDirectory("context-doctor-snapshot-test-")
  try {
    const first = path.join(directory, "first.json")
    const second = path.join(directory, "second.json")
    for (const outFile of [first, second]) {
      const result = capture(outFile)
      assert.equal(result.status, 0, `snapshot run failed (signal ${result.signal}):\n${result.stderr}`)
      assert.ok(/sha256 [0-9a-f]{16}/.test(result.stdout), `the summary line reports a digest; got: ${result.stdout.trim()}`)
    }
    const text = readFileSync(first, "utf8")
    assert.equal(text, readFileSync(second, "utf8"), "the same checkout must always produce the same snapshot")
    assert.ok(!text.includes("SECRET-RAW-CONTENT"), "the capture is driven by fixtures that embed a marked secret; it must never contain it")

    const snapshot = JSON.parse(text) as Record<string, Record<string, any>>
    assert.deepEqual(
      Object.keys(snapshot).sort(),
      ["args", "commands", "commandsAll", "dialogPlans", "format", "palette", "plugin", "viewModel", "viewModelDegenerate"],
    )

    // Presentation surfaces.
    const widths = Object.keys(snapshot.viewModel!)
    assert.ok(widths.length >= 10, "the view model is captured at many widths")
    for (const width of widths) {
      assert.ok(Array.isArray(snapshot.viewModel![width]!.primitives) && snapshot.viewModel![width]!.primitives.length > 20, `text primitives at ${width}`)
      assert.equal(snapshot.viewModel![width]!.layout.contentWidth >= 34, true)
    }
    assert.ok((snapshot.format!.detailed as string[]).length > 20, "the plain-text report is rendered")
    assert.equal((snapshot.commands as unknown[]).length, 10 + 5, "ten fixed bindings plus one per session tab")
    assert.ok((snapshot.args as unknown[]).length >= 10)

    // The server plugin: hook -> store -> typed RPC -> disk -> reload.
    const plugin = snapshot.plugin!
    assert.equal(plugin.diagnosticsFresh!.hookInvocations, 0)
    assert.equal(plugin.reportInvalid!.type, "invalid_input")
    assert.equal(plugin.reportBoom!.data.reason, "hook_error", "a first-capture failure is visible")
    assert.equal(plugin.reportUnknown!.data.reason, "no_capture")
    assert.equal(plugin.diagnosticsLoaded!.hookInvocations, 4, "one failed, one stored, one deduped, one stored")
    assert.equal(plugin.diagnosticsLoaded!.capturesStored, 2)
    assert.equal(plugin.diagnosticsLoaded!.captureFailures, 1)
    assert.equal(plugin.emitted!.length, 2, "two capture events; the identical re-observation was deduped")
    assert.ok(plugin.report!.totals.estimatedInputTokens > 0)
    assert.equal(plugin.report!.history.length, 2, "the two stored snapshots (the identical re-observation added none)")
    assert.equal(plugin.reportAfterUsage!.reported.cumulative.tokens.input, 400_000, "the latest cumulative usage event won; the stale one lost")
    assert.equal(plugin.reportAfterUsage!.reported.auxiliary.length, 1, "the auxiliary (title) usage is listed apart")
    assert.ok(plugin.stats!.totals.sessions >= 2, "rows were really persisted - and not expired by the retention sweep")
    assert.equal(plugin.diagnosticsLoaded!.persistence.flushFailures, 0)
    assert.equal(plugin.diagnosticsLoaded!.persistence.dirtySessions, 0)
    assert.ok(
      (plugin.listHydrated!.sessions as { sessionID: string }[]).some(session => session.sessionID === "ses_test"),
      "the reload restored the session from disk",
    )
    assert.equal(plugin.reportHydrated!.history.length, 2, "with its two-snapshot history")
    assert.equal(plugin.reportHydrated!.errors.hookErrorCount, 0)
    assert.equal(plugin.statsHydrated!.available, true)
  } finally {
    removeDirectory(directory)
  }
})

test("the tool refuses a directory that is not a plugin checkout", () => {
  const directory = tempDirectory("context-doctor-not-a-checkout-")
  try {
    const outFile = path.join(directory, "out.json")
    const result = capture(outFile, ["--root", directory])
    assert.equal(result.status, 1)
    assert.ok(/^SNAPSHOT_FAILED: not a plugin checkout/m.test(result.stderr), `expected a clear refusal; got: ${result.stderr.trim()}`)
    assert.equal(existsSync(outFile), false, "nothing is written for a failed capture")
  } finally {
    removeDirectory(directory)
  }
})

test("the tool is wired as an npm script and documented in the README", () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }
  assert.equal(pkg.scripts["snapshot:behavior"], "bun scripts/behavior-snapshot.ts")
  assert.ok(readFileSync(path.join(REPO_ROOT, "README.md"), "utf8").includes("snapshot:behavior"), "the README explains how to prove a refactor is behavior-preserving")
})
