/**
 * `/context-doctor` command arguments.
 *
 * Arguments are optional and order-independent: `short` / `detailed` / `tools`
 * select the opening tab, `all` (alias `stats`) selects the cross-location
 * dashboard, and a bare number `N` bounds the snapshot-history rows. Unknown
 * tokens are ignored so a typo degrades to the default view rather than an
 * error. Pure: no imports, used by the command flow and the dialog planner.
 */

export type ReportMode = "short" | "detailed" | "tools"

export interface FormatOptions {
  readonly mode?: ReportMode
  /** Show only the last N snapshot history points (bounded by what was captured). */
  readonly lastN?: number
  /** Render the cross-location all-sessions aggregate instead of a session report. */
  readonly stats?: boolean
}

export function parseReportArgs(input: string | undefined): FormatOptions {
  const options: { mode?: ReportMode; lastN?: number; stats?: boolean } = {}
  if (typeof input !== "string") return options
  for (const token of input.trim().split(/\s+/)) {
    if (token === "") continue
    if (token === "short" || token === "detailed" || token === "tools") options.mode = token
    else if (token === "all" || token === "stats") options.stats = true
    else if (/^\d+$/.test(token)) {
      const value = Number.parseInt(token, 10)
      if (Number.isFinite(value) && value >= 1) options.lastN = Math.min(200, value)
    }
    // Unknown tokens are ignored so typos degrade to the default view.
  }
  return options
}
