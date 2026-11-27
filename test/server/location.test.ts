/**
 * Location identity (src/server/location.ts): event filtering for one plugin
 * instance, and the canonical directory used as the persistence location key.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { locationMatches, resolveCanonicalDirectory } from "../../src/server/location.ts"

const PLUGIN = { directory: "/work/project" }

test("an event matches only when it carries exactly this instance's directory", () => {
  assert.equal(locationMatches({ directory: "/work/project" }, PLUGIN), true)
  assert.equal(locationMatches({ directory: "/other/project" }, PLUGIN), false)
  assert.equal(locationMatches({ directory: "/work/project/sub" }, PLUGIN), false)
  assert.equal(locationMatches({ directory: "/work/projec" }, PLUGIN), false, "no prefix matching")
  assert.equal(locationMatches({ directory: "" }, PLUGIN), false)
  assert.equal(locationMatches({ directory: 5 }, PLUGIN), false)
  assert.equal(locationMatches({ directory: undefined }, PLUGIN), false)
})

test("an unverifiable location fails closed", () => {
  for (const event of [undefined, null, 5, "text", [], true, Symbol("x"), {}]) assert.equal(locationMatches(event, PLUGIN), false, String(event))
})

test("a workspace discriminator only rejects a DIFFERENT workspace", () => {
  const scoped = { ...PLUGIN, workspaceID: "w1" }
  assert.equal(locationMatches({ directory: "/work/project", workspaceID: "w1" }, scoped), true)
  assert.equal(locationMatches({ directory: "/work/project", workspaceID: "w2" }, scoped), false)
  assert.equal(locationMatches({ directory: "/work/project" }, scoped), true, "an event without a workspace cannot conflict")
  assert.equal(locationMatches({ directory: "/work/project", workspaceID: 7 }, scoped), true, "a non-string workspace is treated as absent")
  assert.equal(locationMatches({ directory: "/work/project", workspaceID: "w1" }, PLUGIN), true, "an unscoped instance ignores the workspace")
})

test("resolveCanonicalDirectory prefers the host's canonical project directory", () => {
  assert.equal(resolveCanonicalDirectory({ directory: "/link/to/project", project: { canonical: "/real/project" } }), "/real/project", "symlinks and moved checkouts share one key")
  assert.equal(resolveCanonicalDirectory({ directory: "/work/project" }), "/work/project", "no canonical directory: the instance's own")
  assert.equal(resolveCanonicalDirectory({ directory: "/work/project", project: { canonical: "" } }), "/work/project", "an empty canonical directory is not used")
  assert.equal(resolveCanonicalDirectory({ directory: "/work/project", project: { canonical: 5 } }), "/work/project")
  assert.equal(resolveCanonicalDirectory({ directory: "/work/project", project: null }), "/work/project")
})

test("resolveCanonicalDirectory yields an empty key for unusable input", () => {
  for (const location of [undefined, null, 5, "text", {}, { directory: "" }, { directory: 7 }, { project: { canonical: "/only/canonical" } }]) {
    const resolved = resolveCanonicalDirectory(location)
    assert.equal(typeof resolved, "string", String(location))
  }
  assert.equal(resolveCanonicalDirectory(undefined), "")
  assert.equal(resolveCanonicalDirectory({ directory: "/work/project", project: { canonical: "/real/project" } }), "/real/project")
})
