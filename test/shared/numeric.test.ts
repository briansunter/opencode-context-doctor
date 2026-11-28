/**
 * Shared numeric guards (src/shared/numeric.ts). Every number that crosses a
 * trust boundary (plugin options, hook events, database rows) goes through one
 * of these, so their exact semantics matter.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { clampInt, finiteOr } from "../../src/shared/numeric.ts"

test("finiteOr returns finite numbers unchanged and everything else as the fallback", () => {
  for (const value of [0, -0, 1, -1, 1.5, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE]) assert.equal(finiteOr(value, 99), value)
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "5", null, undefined, {}, [], true, false, 5n, Symbol("x"), () => 1]) {
    assert.equal(finiteOr(value, 99), 99, `fallback for ${typeof value} ${String(value)}`)
  }
})

test("finiteOr defaults the fallback to 0", () => {
  assert.equal(finiteOr(Number.NaN), 0)
  assert.equal(finiteOr(undefined), 0)
  assert.equal(finiteOr(7), 7)
})

test("clampInt rounds into the inclusive range", () => {
  assert.equal(clampInt(1.4, 1, 10, 5), 1)
  assert.equal(clampInt(1.5, 1, 10, 5), 2, "rounds half away from zero before clamping")
  assert.equal(clampInt(10.4, 1, 10, 5), 10)
  assert.equal(clampInt(10.5, 1, 10, 5), 10, "rounding to 11 is then clamped to the max")
  assert.equal(clampInt(-7, 1, 10, 5), 1)
  assert.equal(clampInt(0.2, 1, 10, 5), 1)
  assert.equal(clampInt(5, 5, 5, 0), 5, "a degenerate [n, n] range pins the value")
})

test("clampInt returns the fallback VERBATIM for unusable input - the fallback itself is trusted, never clamped", () => {
  // This is the original semantics: callers pass documented defaults that are
  // known to be in range, so clamping the fallback would only hide a mistake.
  assert.equal(clampInt(Number.NaN, 1, 10, -7), -7)
  assert.equal(clampInt("5", 1, 10, 1_000), 1_000)
  assert.equal(clampInt(undefined, 1, 10, 2.5), 2.5, "not rounded either")
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined, "5", {}, [], true]) {
    assert.equal(clampInt(value, 1, 10, 3), 3, `fallback for ${String(value)}`)
  }
})

test("clampInt never yields NaN, Infinity, or a value outside the range for finite input", () => {
  for (let i = -2_000; i < 2_000; i += 1) {
    const value = i / 7
    const clamped = clampInt(value, -3, 3, 0)
    assert.ok(Number.isInteger(clamped) && clamped >= -3 && clamped <= 3, `clampInt(${value}) = ${clamped}`)
  }
})
