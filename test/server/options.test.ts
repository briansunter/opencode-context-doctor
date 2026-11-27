/**
 * Plugin options (src/server/options.ts): defaults, clamping, and the two
 * non-numeric options. A malformed config must never produce an unbounded
 * store, a zero-interval timer, or a negative retention budget.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { OPTION_RANGES, parseOptions, type ResolvedOptions } from "../../src/server/options.ts"
import { persistDefaults } from "../../src/persist/defaults.ts"
import { storeDefaults } from "../../src/session/store.ts"

const DEFAULTS: ResolvedOptions = parseOptions({})

test("defaults match the documented values and the store's own defaults", () => {
  assert.deepEqual(DEFAULTS, {
    maxSessions: 50,
    maxSnapshotsPerSession: 20,
    sessionIdleMs: 86_400_000,
    mcpRefreshMs: 60_000,
    maxRankedTools: 12,
    maxLargestMessages: 5,
    persist: true,
    persistMaxAgeMs: 30 * 86_400_000,
    persistByteBudgetBytes: 32 * 1024 * 1024,
    persistDebounceMs: 1_500,
  })
  assert.equal(DEFAULTS.storageDirectory, undefined, "no storage override by default")
  // The option defaults are the single source for the store and the manager.
  assert.equal(DEFAULTS.maxSessions, storeDefaults.maxSessions)
  assert.equal(DEFAULTS.maxSnapshotsPerSession, storeDefaults.maxSnapshotsPerSession)
  assert.equal(DEFAULTS.sessionIdleMs, storeDefaults.sessionIdleMs)
  assert.equal(DEFAULTS.persistMaxAgeMs, persistDefaults.maxAgeMs)
  assert.equal(DEFAULTS.persistByteBudgetBytes, persistDefaults.byteBudgetBytes)
  assert.equal(DEFAULTS.persistDebounceMs, persistDefaults.debounceMs)
})

test("every numeric option has a sane [min, max, default] range", () => {
  const numericKeys = Object.keys(DEFAULTS).filter(key => typeof DEFAULTS[key as keyof ResolvedOptions] === "number")
  assert.deepEqual(Object.keys(OPTION_RANGES).sort(), numericKeys.sort(), "every numeric option is clamped through the ranges table")
  for (const [key, [min, max, fallback]] of Object.entries(OPTION_RANGES)) {
    assert.ok(min <= fallback && fallback <= max, `${key}: default ${fallback} must lie in [${min}, ${max}]`)
    assert.ok(min < max, `${key}: range must be non-empty`)
  }
})

test("values outside a range are clamped to it, and fractional values are rounded", () => {
  const clamped = parseOptions({
    maxSessions: 1_000_000,
    maxSnapshotsPerSession: -5,
    sessionIdleMs: 1,
    mcpRefreshMs: 99_999_999,
    maxRankedTools: 0,
    maxLargestMessages: 10_000,
    persistMaxAgeMs: 1,
    persistByteBudgetBytes: Number.MAX_SAFE_INTEGER,
    persistDebounceMs: 0.4,
  })
  assert.equal(clamped.maxSessions, 500)
  assert.equal(clamped.maxSnapshotsPerSession, 1)
  assert.equal(clamped.sessionIdleMs, 1_000)
  assert.equal(clamped.mcpRefreshMs, 3_600_000)
  assert.equal(clamped.maxRankedTools, 1)
  assert.equal(clamped.maxLargestMessages, 20)
  assert.equal(clamped.persistMaxAgeMs, 3_600_000)
  assert.equal(clamped.persistByteBudgetBytes, 1_073_741_824)
  assert.equal(clamped.persistDebounceMs, 100, "0.4 rounds to 0 and is then clamped up to the 100ms floor")
  assert.equal(parseOptions({ persistDebounceMs: 1500.6 }).persistDebounceMs, 1501)
})

test("non-numeric, non-finite, and mistyped values fall back to the defaults", () => {
  for (const junk of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "50", null, undefined, {}, [], true, () => 7]) {
    const resolved = parseOptions({ maxSessions: junk, maxSnapshotsPerSession: junk, sessionIdleMs: junk, mcpRefreshMs: junk, maxRankedTools: junk, maxLargestMessages: junk, persistMaxAgeMs: junk, persistByteBudgetBytes: junk, persistDebounceMs: junk })
    for (const key of Object.keys(resolved)) assert.equal(resolved[key as keyof ResolvedOptions], DEFAULTS[key as keyof ResolvedOptions], `${key} for ${String(junk)}`)
  }
})

test("a non-object options value yields the defaults", () => {
  for (const raw of [undefined, null, "junk", 5, true, [], Symbol("x")]) assert.deepEqual(parseOptions(raw), DEFAULTS)
})

test("in-range values pass through untouched", () => {
  const resolved = parseOptions({ maxSessions: 7, maxSnapshotsPerSession: 3, sessionIdleMs: 5_000, mcpRefreshMs: 0, maxRankedTools: 40, maxLargestMessages: 1, persistMaxAgeMs: 72 * 86_400_000, persistByteBudgetBytes: 2_097_152, persistDebounceMs: 250 })
  assert.deepEqual(resolved, { ...DEFAULTS, maxSessions: 7, maxSnapshotsPerSession: 3, sessionIdleMs: 5_000, mcpRefreshMs: 0, maxRankedTools: 40, maxLargestMessages: 1, persistMaxAgeMs: 72 * 86_400_000, persistByteBudgetBytes: 2_097_152, persistDebounceMs: 250 })
})

test("persist is disabled only by the literal false; every other value means enabled", () => {
  for (const value of [false]) assert.equal(parseOptions({ persist: value }).persist, false)
  for (const value of [true, undefined, null, 0, "", "false", "no", {}, []]) assert.equal(parseOptions({ persist: value }).persist, true, `persist: ${String(value)}`)
})

test("storageDirectory is taken as any non-empty string; otherwise the key is omitted entirely", () => {
  assert.equal(parseOptions({ storageDirectory: "/tmp/state" }).storageDirectory, "/tmp/state")
  // Not trimmed: a whitespace-only value is non-empty and is taken verbatim.
  assert.equal(parseOptions({ storageDirectory: "   " }).storageDirectory, "   ")
  for (const value of ["", null, undefined, 5, {}, []]) {
    const resolved = parseOptions({ storageDirectory: value })
    assert.equal("storageDirectory" in resolved, false, `storageDirectory: ${JSON.stringify(value)} must be omitted, not set to undefined or ""`)
  }
})

test("unknown options are ignored and each call returns a fresh object", () => {
  const resolved = parseOptions({ maxSessions: 9, somethingNew: true, nested: { deep: 1 } })
  assert.equal(resolved.maxSessions, 9)
  assert.equal("somethingNew" in resolved, false)
  assert.notEqual(resolved, parseOptions({}))
  assert.deepEqual(Object.keys(DEFAULTS), Object.keys(parseOptions({ maxSessions: 1 })), "the resolved shape never depends on the input")
})
