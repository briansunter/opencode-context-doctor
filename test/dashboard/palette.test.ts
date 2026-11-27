/**
 * Theme palette resolution (src/dashboard/palette.ts): host tokens are
 * preferred, RGBA instances converted, and every color falls back per mode.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { RGBA } from "@opentui/core"
import { paletteFrom } from "../../src/dashboard/palette.ts"

test("palette prefers semantic theme tokens, converts RGBA, and falls back per mode", () => {
  const themed = paletteFrom({ text: { base: "#token-base", muted: "#token-muted" }, accent: { base: "#token-accent" } }, "dark")
  assert.equal(themed.base, "#token-base")
  assert.equal(themed.muted, "#token-muted")
  assert.equal(themed.heading, "#token-accent")
  assert.equal(themed.accent, "#token-accent")

  // ResolvedTheme shape: RGBA instances on text/action/feedback tokens.
  const resolved = paletteFrom(
    {
      text: {
        base: RGBA.fromInts(0xe6, 0xed, 0xf3),
        muted: RGBA.fromInts(0x8b, 0x94, 0x9e),
        action: { primary: { base: RGBA.fromInts(0x58, 0xa6, 0xff) } },
        feedback: {
          success: { base: RGBA.fromInts(0x3f, 0xb9, 0x50) },
          warning: { base: RGBA.fromInts(0xd2, 0x99, 0x22) },
          error: { base: RGBA.fromInts(0xf8, 0x51, 0x49) },
          info: { base: RGBA.fromInts(0x58, 0xa6, 0xff) },
        },
      },
      border: { base: RGBA.fromInts(0x3d, 0x44, 0x4d) },
    },
    "dark",
  )
  assert.equal(resolved.base.toLowerCase(), "#e6edf3")
  assert.equal(resolved.accent.toLowerCase(), "#58a6ff")
  assert.equal(resolved.success.toLowerCase(), "#3fb950")
  assert.equal(resolved.border.toLowerCase(), "#3d444d")

  const dark = paletteFrom(undefined, "dark")
  assert.equal(dark.base, "#e6edf3")
  const light = paletteFrom({}, "light")
  assert.equal(light.base, "#1f2328")
  assert.equal(light.muted, "#59636e")
})
