/**
 * Theme palette: resolves the dashboard's display colors.
 *
 * Prefers the host's semantic theme tokens when the optional `@opencode/theme`
 * peer provides them (token paths are probed defensively, RGBA instances are
 * converted to hex) and falls back per color to a static light/dark palette.
 * `toneColor` is the single place that maps a view-model `Tone` to a color.
 */
import { RGBA, rgbToHex } from "@opentui/core"
import { Tone } from "./layout.ts"

// ---------------------------------------------------------------------------
// Theme palette
// ---------------------------------------------------------------------------

export interface DashboardPalette {
  readonly base: string
  readonly muted: string
  readonly heading: string
  readonly accent: string
  readonly success: string
  readonly warning: string
  readonly error: string
  readonly info: string
  readonly border: string
  readonly barEmpty: string
}

/**
 * Resolve display colors from the host's semantic theme tokens when available
 * (@opencode/theme is an optional peer, so token paths are probed defensively
 * and RGBA instances are converted to hex) with a static light/dark fallback
 * palette.
 */
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

export function paletteFrom(theme: unknown, themeMode: string | undefined): DashboardPalette {
  const root = theme as {
    text?: Record<string, unknown> & {
      feedback?: Record<string, { base?: unknown }>
    }
    markdown?: { link?: unknown }
    accent?: Record<string, unknown>
    hue?: Record<string, Record<string, unknown>>
    border?: { base?: unknown }
  } | null | undefined
  const light = themeMode === "light"

  // Only hex strings are usable (OpenTUI renders anything else as magenta).
  // RGBA tokens are duck-typed as well: the host's theme may hold instances
  // from its own copy of @opentui/core, where instanceof is false. An RGBA
  // whose intent is not a fixed RGB value (a system theme's terminal-default
  // or indexed color) falls back instead of pinning its RGB snapshot.
  const asColor = (value: unknown, fallback: string): string => {
    if (typeof value === "string") {
      const text = value.trim()
      return HEX.test(text) ? text : fallback
    }
    if (value instanceof RGBA || (typeof value === "object" && value !== null && typeof (value as { toInts?: unknown }).toInts === "function")) {
      const intent = (value as { intent?: unknown }).intent
      if (intent !== undefined && intent !== "rgb") return fallback
      try {
        const hex = rgbToHex(value as RGBA)
        return HEX.test(hex) ? hex : fallback
      } catch {
        return fallback
      }
    }
    return fallback
  }
  const pick = (group: Record<string, unknown> | undefined, keys: readonly string[], fallback: string): string => {
    for (const key of keys) {
      // RGBA tokens (the host's resolved theme) count, not only hex strings.
      const color = asColor(group?.[key], "")
      if (color.length > 0) return color
    }
    return fallback
  }

  const darkAccent = light ? "#0969da" : "#58a6ff"
  // markdown.link is the theme's interactive accent as a foreground color,
  // resolved for the current mode (OpenCode's default theme: #fab283).
  // text.action.primary is deliberately not used: it is the text color drawn
  // *on* a primary button and equals text.base in the default theme, which
  // flattened every heading and accent into plain text.
  const accent = asColor(root?.markdown?.link, pick(root?.accent, ["base", "fg", "primary"], asColor(root?.hue?.accent?.["500"], darkAccent)))
  const base = pick(root?.text, ["base", "primary", "default"], light ? "#1f2328" : "#e6edf3")
  const muted = pick(root?.text, ["muted", "subtle", "secondary", "base"], light ? "#59636e" : "#8b949e")
  const border = asColor(root?.border?.base, light ? "#d1d9e0" : "#3d444d")
  const feedback = (kind: string, fallback: string) => asColor(root?.text?.feedback?.[kind]?.base, fallback)

  return {
    base,
    muted,
    heading: accent,
    accent,
    success: feedback("success", light ? "#1a7f37" : "#3fb950"),
    warning: feedback("warning", light ? "#9a6700" : "#d29922"),
    error: feedback("error", light ? "#cf222e" : "#f85149"),
    info: feedback("info", light ? "#0969da" : "#58a6ff"),
    border,
    barEmpty: border,
  }
}

export function toneColor(tone: Tone, colors: DashboardPalette): string {
  switch (tone) {
    case "muted":
      return colors.muted
    case "accent":
      return colors.accent
    case "success":
      return colors.success
    case "warning":
      return colors.warning
    case "error":
      return colors.error
    case "info":
      return colors.info
    default:
      return colors.base
  }
}
