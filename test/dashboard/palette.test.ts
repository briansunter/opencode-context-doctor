/**
 * Theme palette resolution (src/dashboard/palette.ts): host tokens are
 * preferred, RGBA instances converted, and every color falls back per mode.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { RGBA } from "@opentui/core"
import { paletteFrom } from "../../src/dashboard/palette.ts"

test("palette prefers semantic theme tokens, converts RGBA, and falls back per mode", () => {
  const themed = paletteFrom({ text: { base: "#101112", muted: "#202122" }, accent: { base: "#303132" } }, "dark")
  assert.equal(themed.base, "#101112")
  assert.equal(themed.muted, "#202122")
  assert.equal(themed.heading, "#303132")
  assert.equal(themed.accent, "#303132")

  // ResolvedTheme shape: RGBA instances on text/action/feedback tokens.
  const resolved = paletteFrom(
    {
      text: {
        base: RGBA.fromInts(0xe6, 0xed, 0xf3),
        muted: RGBA.fromInts(0x8b, 0x94, 0x9e),
        feedback: {
          success: { base: RGBA.fromInts(0x3f, 0xb9, 0x50) },
          warning: { base: RGBA.fromInts(0xd2, 0x99, 0x22) },
          error: { base: RGBA.fromInts(0xf8, 0x51, 0x49) },
          info: { base: RGBA.fromInts(0x58, 0xa6, 0xff) },
        },
      },
      border: { base: RGBA.fromInts(0x3d, 0x44, 0x4d) },
      markdown: { link: RGBA.fromInts(0x58, 0xa6, 0xff) },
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

// ---------------------------------------------------------------------------
// every fallback, and the tone -> color map
// ---------------------------------------------------------------------------

import { toneColor, type DashboardPalette } from "../../src/dashboard/palette.ts"

const DARK: DashboardPalette = {
  base: "#e6edf3",
  muted: "#8b949e",
  heading: "#58a6ff",
  accent: "#58a6ff",
  success: "#3fb950",
  warning: "#d29922",
  error: "#f85149",
  info: "#58a6ff",
  border: "#3d444d",
  barEmpty: "#3d444d",
}

const LIGHT: DashboardPalette = {
  base: "#1f2328",
  muted: "#59636e",
  heading: "#0969da",
  accent: "#0969da",
  success: "#1a7f37",
  warning: "#9a6700",
  error: "#cf222e",
  info: "#0969da",
  border: "#d1d9e0",
  barEmpty: "#d1d9e0",
}

test("regression: RGBA text and accent tokens are honored, not replaced by the fallback", () => {
  const palette = paletteFrom(
    {
      text: { base: RGBA.fromInts(0x12, 0x34, 0x56), muted: RGBA.fromInts(0x65, 0x43, 0x21) },
      accent: { base: RGBA.fromInts(0xab, 0xcd, 0xef) },
    },
    "dark",
  )
  assert.equal(palette.base.toLowerCase(), "#123456")
  assert.equal(palette.muted.toLowerCase(), "#654321")
  assert.equal(palette.accent.toLowerCase(), "#abcdef")
})

test("with no theme tokens every color falls back to the static dark palette", () => {
  assert.deepEqual(paletteFrom(undefined, "dark"), DARK)
  assert.deepEqual(paletteFrom({}, "dark"), DARK)
  assert.deepEqual(paletteFrom(null, "dark"), DARK)
})

test("the light palette is used only when the theme mode is exactly 'light'", () => {
  assert.deepEqual(paletteFrom(undefined, "light"), LIGHT)
  for (const mode of [undefined, "", "dark", "DARK", "Light", "system", "auto"]) {
    assert.deepEqual(paletteFrom(undefined, mode), DARK, `mode ${String(mode)}`)
  }
})

test("a theme that is not an object degrades to the fallback palette without throwing", () => {
  for (const theme of ["dark", 5, true, [], null, undefined]) {
    assert.deepEqual(paletteFrom(theme, "dark"), DARK, `theme ${String(theme)}`)
    assert.ok(DARK.barEmpty === DARK.border, "the empty part of a bar is drawn in the border color")
  }
})

test("base text color: base, then primary, then default, then the fallback", () => {
  assert.equal(paletteFrom({ text: { base: "#110101" } }, "dark").base, "#110101")
  assert.equal(paletteFrom({ text: { primary: "#120202" } }, "dark").base, "#120202")
  assert.equal(paletteFrom({ text: { default: "#130303" } }, "dark").base, "#130303")
  assert.equal(paletteFrom({ text: { base: "#110101", primary: "#120202" } }, "dark").base, "#110101", "base wins over primary")
  assert.equal(paletteFrom({ text: { base: "" } }, "dark").base, "#e6edf3", "an empty string is not a color")
  assert.equal(paletteFrom({ text: { base: 7 } }, "dark").base, "#e6edf3", "neither is a number")
})

test("muted text color falls through to the base text color before the static fallback", () => {
  assert.equal(paletteFrom({ text: { muted: "#140404" } }, "dark").muted, "#140404")
  assert.equal(paletteFrom({ text: { subtle: "#150505" } }, "dark").muted, "#150505")
  assert.equal(paletteFrom({ text: { secondary: "#160606", muted: 1 } }, "dark").muted, "#160606", "a non-string muted is skipped")
  assert.equal(paletteFrom({ text: { base: "#110101" } }, "dark").muted, "#110101", "no dedicated muted token: reuse the base color")
  assert.equal(paletteFrom({ text: { base: "#110101", subtle: "#150505" } }, "dark").muted, "#150505", "subtle wins over base")
})

test("accent color: markdown.link, then accent.base/fg/primary, then hue.500, then the fallback", () => {
  const accent = (theme: unknown, mode: string | undefined = "dark") => {
    const palette = paletteFrom(theme, mode)
    return [palette.accent, palette.heading, palette.info]
  }
  assert.deepEqual(accent({ markdown: { link: "#170707" }, accent: { base: "#180808" } }), ["#170707", "#170707", DARK.info], "the heading follows the accent; info does not")
  assert.deepEqual(accent({ text: { action: { primary: { base: "#170707" } } }, accent: { base: "#180808" } }), ["#180808", "#180808", DARK.info], "the on-button text color never counts")
  assert.deepEqual(accent({ accent: { base: "#180808" } }), ["#180808", "#180808", DARK.info])
  assert.deepEqual(accent({ accent: { fg: "#190909" } }), ["#190909", "#190909", DARK.info])
  assert.deepEqual(accent({ accent: { primary: "#120202" } }), ["#120202", "#120202", DARK.info])
  assert.deepEqual(accent({ hue: { accent: { "500": "#1a0a0a" } } }), ["#1a0a0a", "#1a0a0a", DARK.info])
  assert.deepEqual(accent({ accent: { fg: "#190909" }, hue: { accent: { "500": "#1a0a0a" } } }), ["#190909", "#190909", DARK.info], "accent.fg beats hue")
  assert.deepEqual(accent({ accent: { base: "", fg: 5 } }, "light"), ["#0969da", "#0969da", LIGHT.info], "ill-typed tokens are skipped")
})

test("feedback tokens color success/warning/error/info; each falls back on its own", () => {
  const palette = paletteFrom({ text: { feedback: { success: { base: "#1b0b0b" }, error: { base: "#1c0c0c" } } } }, "dark")
  assert.deepEqual([palette.success, palette.warning, palette.error, palette.info], ["#1b0b0b", DARK.warning, "#1c0c0c", DARK.info])
  const light = paletteFrom({ text: { feedback: { warning: { base: "#1d0d0d" } } } }, "light")
  assert.deepEqual([light.success, light.warning, light.error, light.info], [LIGHT.success, "#1d0d0d", LIGHT.error, LIGHT.info])
})

test("border color comes from border.base and is reused for the empty part of bars", () => {
  const palette = paletteFrom({ border: { base: "#1e0e0e" } }, "dark")
  assert.equal(palette.border, "#1e0e0e")
  assert.equal(palette.barEmpty, "#1e0e0e")
  assert.equal(paletteFrom({ border: { base: "" } }, "light").border, LIGHT.border)
})

test("RGBA theme values are converted to hex; values that cannot be converted fall back", () => {
  const rgba = (r: number, g: number, b: number) => RGBA.fromInts(r, g, b)
  const palette = paletteFrom({ text: { base: rgba(0xe6, 0xed, 0xf3), muted: rgba(0x8b, 0x94, 0x9e) }, accent: { base: rgba(0x58, 0xa6, 0xff) }, border: { base: rgba(0x3d, 0x44, 0x4d) } }, "dark")
  assert.equal(palette.base.toLowerCase(), "#e6edf3")
  assert.equal(palette.muted.toLowerCase(), "#8b949e")
  assert.equal(palette.accent.toLowerCase(), "#58a6ff")
  assert.equal(palette.border.toLowerCase(), "#3d444d")
  assert.equal(palette.barEmpty.toLowerCase(), "#3d444d")
})

test("toneColor maps every semantic tone to its palette color", () => {
  assert.deepEqual(
    ["base", "muted", "accent", "success", "warning", "error", "info"].map(tone => toneColor(tone as never, DARK)),
    ["#e6edf3", "#8b949e", "#58a6ff", "#3fb950", "#d29922", "#f85149", "#58a6ff"],
  )
  assert.equal(toneColor("not-a-tone" as never, LIGHT), LIGHT.base, "an unknown tone is ordinary text")
})

test("an RGBA token from another copy of @opentui/core (instanceof fails) is still converted", () => {
  const foreign = { toInts: () => [0x11, 0x22, 0x33, 0xff] as [number, number, number, number] }
  assert.equal(paletteFrom({ text: { base: foreign } }, "dark").base.toLowerCase(), "#112233")
})

test("regression: the accent is the theme's link/accent color, not the on-button text color", () => {
  // OpenCode's default theme: the text drawn on a primary button equals the
  // base text color, while markdown.link carries the real accent.
  const palette = paletteFrom(
    {
      text: { base: RGBA.fromInts(0xee, 0xee, 0xee), action: { primary: { base: RGBA.fromInts(0xee, 0xee, 0xee) } } },
      markdown: { link: RGBA.fromInts(0xfa, 0xb2, 0x83) },
      accent: { base: RGBA.fromInts(0x01, 0x02, 0x03) },
    },
    "dark",
  )
  assert.equal(palette.accent.toLowerCase(), "#fab283")
  assert.equal(palette.heading.toLowerCase(), "#fab283")
  assert.notEqual(palette.accent, palette.base)
  // Without markdown.link the accent group is next; text.action.primary never counts.
  assert.equal(paletteFrom({ text: { action: { primary: { base: "#eeeeee" } } }, accent: { base: "#123456" } }, "dark").accent, "#123456")
  assert.equal(paletteFrom({ text: { action: { primary: { base: "#eeeeee" } } } }, "dark").accent, DARK.accent)
})

test("malformed color strings, unusable RGBA values, and non-fixed intents fall back", () => {
  assert.equal(paletteFrom({ text: { base: "not-a-color" } }, "dark").base, DARK.base)
  assert.equal(paletteFrom({ text: { base: "#12345" } }, "dark").base, DARK.base)
  assert.equal(paletteFrom({ text: { base: "#ABCDEF" } }, "dark").base, "#ABCDEF")
  assert.equal(paletteFrom({ text: { muted: { toInts: () => [Number.NaN, 0, 0, 255] } } }, "dark").muted, DARK.muted)
  assert.equal(paletteFrom({ text: { base: { intent: "default", toInts: () => [255, 255, 255, 255] } } }, "light").base, LIGHT.base)
  assert.equal(paletteFrom({ text: { base: { intent: "indexed", toInts: () => [1, 2, 3, 255] } } }, "dark").base, DARK.base)
  assert.equal(paletteFrom({ text: { base: { intent: "rgb", toInts: () => [1, 2, 3, 255] } } }, "dark").base, "#010203")
})
