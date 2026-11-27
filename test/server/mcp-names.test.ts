/**
 * MCP server-name cache (src/server/mcp-names.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { createMcpNameCache, extractMcpServerNames } from "../../src/server/mcp-names.ts"
import { sleep } from "../support/tmp.ts"

test("extractMcpServerNames keeps non-empty string names and drops everything else", () => {
  assert.deepEqual(extractMcpServerNames([{ name: "github" }, { name: "docs" }, { name: "" }, { title: "not-a-name" }, null, 5, "text", [], { name: 7 }, { name: "notion" }]), ["github", "docs", "notion"])
  assert.deepEqual(extractMcpServerNames([]), [])
})

test("the cache is empty until the first refresh resolves", async () => {
  let resolveList: (value: unknown) => void = () => {}
  const cache = createMcpNameCache(() => new Promise(resolve => void (resolveList = resolve)))
  assert.deepEqual(cache.names(), [])
  const refreshing = cache.refresh()
  assert.deepEqual(cache.names(), [], "not populated before the registry answers")
  resolveList({ location: { directory: "/x" }, data: [{ name: "github" }, { name: "docs" }] })
  await refreshing
  assert.deepEqual(cache.names(), ["github", "docs"])
})

test("refresh replaces the cache with the registry's latest answer", async () => {
  let answer: unknown = { data: [{ name: "github" }] }
  const cache = createMcpNameCache(async () => answer)
  await cache.refresh()
  assert.deepEqual(cache.names(), ["github"])
  answer = { data: [{ name: "linear" }, { name: "github" }] }
  await cache.refresh()
  assert.deepEqual(cache.names(), ["linear", "github"], "order follows the registry")
})

test("a malformed reply keeps the previous cache (grouping never silently degrades to 'other')", async () => {
  let answer: unknown = { data: [{ name: "github" }] }
  const cache = createMcpNameCache(async () => answer)
  await cache.refresh()
  for (const malformed of [undefined, null, 5, "text", {}, { data: null }, { data: "github" }, { data: { name: "github" } }]) {
    answer = malformed
    await cache.refresh()
    assert.deepEqual(cache.names(), ["github"], `kept after reply ${JSON.stringify(malformed)}`)
  }
})

test("an empty server list is a well-formed reply and DOES clear the cache", async () => {
  let answer: unknown = { data: [{ name: "github" }] }
  const cache = createMcpNameCache(async () => answer)
  await cache.refresh()
  answer = { data: [] }
  await cache.refresh()
  assert.deepEqual(cache.names(), [], "every server was removed from the registry")
  answer = { data: [{ nope: true }] }
  await cache.refresh()
  assert.deepEqual(cache.names(), [], "a list with no valid names is empty, not stale")
})

test("a throwing registry keeps the previous cache and never propagates", async () => {
  let fail = false
  const cache = createMcpNameCache(async () => {
    if (fail) throw new Error("mcp registry unavailable")
    return { data: [{ name: "github" }] }
  })
  await cache.refresh()
  fail = true
  await assert.doesNotReject(cache.refresh())
  assert.deepEqual(cache.names(), ["github"])
})

test("ready() never hangs on a slow registry, and a late answer still lands", async () => {
  let resolveList: (value: unknown) => void = () => {}
  const cache = createMcpNameCache(() => new Promise(resolve => void (resolveList = resolve)))
  const started = Date.now()
  await cache.ready(20)
  assert.ok(Date.now() - started < 500, "ready resolves after the timeout even though the registry has not answered")
  assert.deepEqual(cache.names(), [])
  resolveList({ data: [{ name: "github" }] })
  await sleep(0)
  assert.deepEqual(cache.names(), ["github"], "the late refresh still populates the cache")
})

test("ready() resolves as soon as the registry answers, without waiting out the timeout", async () => {
  const cache = createMcpNameCache(async () => ({ data: [{ name: "github" }] }))
  const started = Date.now()
  await cache.ready(60_000)
  assert.ok(Date.now() - started < 1_000, "a fast registry is not delayed by a long timeout")
  assert.deepEqual(cache.names(), ["github"])
})

test("names() is stable between refreshes and changes only when a refresh lands", async () => {
  let answer: unknown = { data: [{ name: "github" }] }
  const cache = createMcpNameCache(async () => answer)
  await cache.refresh()
  const before = cache.names()
  assert.equal(cache.names(), before, "the same array until the next refresh")
  answer = { data: [{ name: "linear" }] }
  await cache.refresh()
  assert.notEqual(cache.names(), before, "a refresh installs a new array")
  assert.deepEqual(before, ["github"], "previously returned arrays are never mutated in place")
  assert.deepEqual(cache.names(), ["linear"])
})
