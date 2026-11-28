import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

const root = new URL("../", import.meta.url)

test("the GitHub-installed TUI entry is precompiled without Bun's React JSX runtime", async () => {
  const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"))
  const entry = manifest.exports["./tui"]
  assert.match(entry, /^\.\/dist\/.*\.js$/)
  assert.ok(manifest.files.includes("dist"))
  const code = await readFile(new URL(entry, root), "utf8")
  assert.match(code, /context-doctor\.tui/)
  assert.doesNotMatch(code, /["']react(?:\/[^"']*)?["']/)
  assert.doesNotMatch(code, /(?:import|from)\s+["'][^"']*\.tsx["']/)
  for (const name of ["build", "prepare", "install", "postinstall", "prepack"]) {
    assert.equal(manifest.scripts[name], undefined, `GitHub installs must not need a ${name} lifecycle script`)
  }
})
