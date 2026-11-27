/**
 * Dashboard view model: what each tab of the session report and the
 * all-sessions statistics shows.
 *
 * Everything here is deterministic and renderer-free: tab sets and dialog
 * plans, headers, KPI rows, composition bars and insights, the usage models,
 * and the details prose. The JSX layer (./shell.tsx and the two dashboards)
 * only maps semantic tones onto theme colors.
 *
 * Denominators are explicit and never borrowed:
 * - system / messages / tool-schema shares are fractions of the *estimated
 *   input total* for this snapshot,
 * - context utilization is the snapshot estimate over the model registry's
 *   context window (never a provider-reported percentage),
 * - cumulative usage totals are never divided by anything.
 *
 * No raw prompt/message/tool content exists in the payloads, so no view-model
 * string can leak any; tests assert the marked fixture secret never appears.
 *
 * Primitives live in ./layout.ts, the table engine in ./table.ts, and the
 * per-view tables in ./report-tables.ts.
 */
import type { FormatOptions, ReportMode } from "./args.ts"
import { formatClock, formatModel, formatPercent, formatTokens } from "./format.ts"
import {
  barCells,
  elideEnd,
  elideMiddle,
  formatHuman,
  ratioOf,
  toneForUtilization,
  wrapProse,
  type AlignedBarRow,
  type BarCells,
  type DashboardLayout,
  type DashboardTab,
  type Kpi,
  type Tone,
} from "./layout.ts"
import { largestMessagesTable, locationsTable, partTypesTable, rolesTable } from "./report-tables.ts"
import { tableLines } from "./table.ts"
import type { GlobalStatsPayload, ReportPayload } from "../types.ts"

export const SESSION_TABS: readonly DashboardTab[] = [
  { id: "overview", title: "Overview", bind: "1" },
  { id: "tools", title: "Tools", bind: "2" },
  { id: "history", title: "History", bind: "3" },
  { id: "usage", title: "Usage", bind: "4" },
  { id: "details", title: "Details", bind: "5" },
]

export const ALL_SESSIONS_TABS: readonly DashboardTab[] = [
  { id: "overview", title: "Overview", bind: "1" },
  { id: "tools", title: "Tools", bind: "2" },
  { id: "sessions", title: "Sessions", bind: "3" },
  { id: "usage", title: "Usage", bind: "4" },
  { id: "details", title: "Details", bind: "5" },
]

export interface SessionDialogPlan {
  readonly scope: "session"
  readonly tabs: readonly DashboardTab[]
  readonly initialTabId: string
  /** Bound on history rows (from the `N` argument). */
  readonly lastN?: number
}

export interface AllSessionsDialogPlan {
  readonly scope: "all"
  readonly tabs: readonly DashboardTab[]
  readonly initialTabId: string
}

/**
 * Map the legacy slash-command arguments onto the dashboard. The arguments
 * keep their meaning: `tools` opens on the Tools tab, `short`/`detailed` (and
 * the default) open on Overview, `N` bounds the history rows. `all`/`stats`
 * never reaches this planner (the flow renders the all-sessions dashboard).
 */
export function sessionDialogPlan(options: FormatOptions): SessionDialogPlan {
  const mode: ReportMode | undefined = options.mode
  return {
    scope: "session",
    tabs: SESSION_TABS,
    initialTabId: mode === "tools" ? "tools" : "overview",
    lastN: options.lastN,
  }
}

export function allSessionsDialogPlan(): AllSessionsDialogPlan {
  return { scope: "all", tabs: ALL_SESSIONS_TABS, initialTabId: "overview" }
}
// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export interface HeaderModel {
  readonly title: string
  readonly badge: string
  readonly badgeTone: Tone
  readonly meta: readonly string[]
}

function fitMeta(meta: readonly string[], layout: DashboardLayout): readonly string[] {
  const out: string[] = []
  let used = 0
  for (const item of meta) {
    const prefix = out.length === 0 ? "" : " · "
    if (used + prefix.length + item.length <= layout.contentWidth) {
      out.push(item)
      used += prefix.length + item.length
    } else {
      const remaining = layout.contentWidth - used - prefix.length
      if (remaining >= 4) out.push(elideEnd(item, remaining))
      break
    }
  }
  return out
}

export function sessionHeader(report: ReportPayload, layout: DashboardLayout): HeaderModel {
  const idWidth = layout.tier === "narrow" ? 14 : layout.tier === "medium" ? 22 : 30
  const meta = [
    elideMiddle(report.sessionID, idWidth),
    `${formatClock(report.capturedAt)}Z`,
    `agent ${report.agent}`,
    elideEnd(formatModel(report.model), layout.tier === "narrow" ? 18 : 34),
  ]
  return {
    title: "Context Doctor",
    badge: "≈ est",
    badgeTone: "info",
    meta: fitMeta(meta, layout),
  }
}

export function allSessionsHeader(stats: GlobalStatsPayload, layout: DashboardLayout): HeaderModel {
  const meta = [
    `${stats.totals.sessions} sessions · ${stats.totals.snapshots} snapshots`,
    `${stats.totals.locations} location${stats.totals.locations === 1 ? "" : "s"}`,
    `generated ${formatClock(stats.generatedAt)}Z`,
  ]
  return {
    title: "Context Doctor · all sessions",
    badge: "captured only",
    badgeTone: "info",
    meta: fitMeta(meta, layout),
  }
}

// ---------------------------------------------------------------------------
// Composition bars and insights (session overview)
// ---------------------------------------------------------------------------

export interface CompositionBlock {
  readonly totalTokens: number
  readonly totalText: string
  readonly rows: readonly AlignedBarRow[]
}

/**
 * System / messages / tool-schema split of the estimated input total.
 * Denominator is always `totals.estimatedInputTokens` (this snapshot).
 */
export function compositionBlock(report: ReportPayload, layout: DashboardLayout): CompositionBlock {
  const total = report.totals.estimatedInputTokens
  const narrowLabels = layout.tier === "narrow"
  const entries = [
    { label: narrowLabels ? "sys" : "system", tokens: report.totals.systemTokens, note: `${report.system.parts} parts` },
    { label: narrowLabels ? "msgs" : "messages", tokens: report.totals.messageTokens, note: `${report.messages.total} msgs` },
    { label: narrowLabels ? "tools" : "tool schemas", tokens: report.totals.toolTokens, note: `${report.tools.total} tools` },
  ]
  const labelWidth = Math.max(...entries.map(entry => entry.label.length))
  const valueWidth = Math.max(6, ...entries.map(entry => formatHuman(entry.tokens).length))
  const rows: AlignedBarRow[] = entries.map(({ label, tokens, note }) => {
    const share = ratioOf(tokens, total)
    return {
      label: label.padEnd(labelWidth),
      bar: barCells(share, layout.barWidth),
      value: formatHuman(tokens).padStart(valueWidth),
      percent: formatPercent(share).padStart(6),
      note: layout.tier === "narrow" ? "" : elideEnd(note, 18),
      tone: "accent",
    }
  })
  return { totalTokens: total, totalText: formatTokens(total), rows }
}

export interface Insight {
  readonly text: string
  readonly tone: Tone
}

/** Dominant consumer of the estimated input, denominator = snapshot total. */
export function dominantConsumerInsight(report: ReportPayload): Insight | undefined {
  const total = report.totals.estimatedInputTokens
  if (total <= 0) return undefined
  const parts = [
    { label: "system prompt", tokens: report.totals.systemTokens },
    { label: "messages", tokens: report.totals.messageTokens },
    { label: "tool schemas", tokens: report.totals.toolTokens },
  ].filter(part => part.tokens > 0)
  if (parts.length === 0) return undefined
  const top = parts.reduce((a, b) => (b.tokens > a.tokens ? b : a))
  const share = ratioOf(top.tokens, total)
  return {
    text: `${top.label} dominate · ${formatPercent(share)} of est. input (${formatTokens(top.tokens)} of ${formatTokens(total)} tok)`,
    tone: "accent",
  }
}

/** Top tool-schema consumer; denominator = the tool-schema subtotal. */
export function topSchemaToolInsight(report: ReportPayload): Insight | undefined {
  if (report.tools.ranked.length === 0 || report.tools.estimatedTokens <= 0) return undefined
  const top = report.tools.ranked[0]!
  const share = ratioOf(top.estimatedTokens, report.tools.estimatedTokens)
  return {
    text: `${top.id} is the largest schema · ${formatTokens(top.estimatedTokens)} of ${formatTokens(report.tools.estimatedTokens)} tok (${formatPercent(share)})`,
    tone: "accent",
  }
}
// ---------------------------------------------------------------------------
// KPI rows
// ---------------------------------------------------------------------------

export function sessionKpis(report: ReportPayload): readonly Kpi[] {
  const total = report.totals.estimatedInputTokens
  const window = report.reported.contextWindowTokens
  const pct = report.reported.utilizationEstimatedPct
  return [
    {
      label: "est. input ≈",
      value: formatHuman(total),
      sub: `${formatTokens(total)} tok`,
      tone: "accent",
      estimate: true,
    },
    window !== undefined
      ? {
          label: "context",
          value: pct !== undefined ? `${pct.toFixed(1)}%` : "n/a",
          sub: `${formatHuman(window)} window`,
          tone: toneForUtilization(pct),
          estimate: true,
        }
      : { label: "context", value: "n/a", sub: "window unknown", tone: "muted" },
    { label: "messages", value: String(report.messages.total), sub: `${report.tools.total} tools`, tone: "base" },
    { label: "model", value: `${report.model.providerID}/${report.model.id}`, sub: `agent ${report.agent}`, tone: "base" },
  ]
}

export function allSessionsKpis(stats: GlobalStatsPayload): readonly Kpi[] {
  return [
    { label: "sessions", value: formatTokens(stats.totals.sessions), sub: `${formatTokens(stats.totals.snapshots)} snapshots`, tone: "base" },
    {
      label: "avg latest ≈",
      value: formatHuman(stats.context.avgLatestEstimatedInputTokens),
      sub: "est per session",
      tone: "accent",
      estimate: true,
    },
    {
      label: "peak ≈",
      value: formatHuman(stats.context.peakEstimatedInputTokens),
      sub: "est per session",
      tone: "accent",
      estimate: true,
    },
    { label: "locations", value: String(stats.totals.locations), sub: `cap ${stats.retention.maxSessionsPerLocation}/loc`, tone: "base" },
  ]
}

// ---------------------------------------------------------------------------
// Usage tab
// ---------------------------------------------------------------------------

export interface UsageBar {
  readonly label: string
  readonly bar: BarCells
  readonly value: string
  readonly percent: string | undefined
  readonly tone: Tone
}

export interface UsageModel {
  readonly available: boolean
  readonly kpis: readonly Kpi[]
  readonly kv: readonly { readonly key: string; readonly value: string; readonly tone?: Tone }[]
  readonly auxiliary: readonly { readonly key: string; readonly value: string }[]
  readonly utilization: UsageBar | undefined
  readonly notes: readonly string[]
}

function reportedKpis(tokens: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }): readonly Kpi[] {
  return [
    { label: "input", value: formatHuman(tokens.input), sub: `${formatTokens(tokens.input)} tok`, tone: "base" },
    { label: "output", value: formatHuman(tokens.output), sub: `${formatTokens(tokens.output)} tok`, tone: "base" },
    { label: "cache read", value: formatHuman(tokens.cacheRead), sub: `${formatTokens(tokens.cacheRead)} tok`, tone: "base" },
    { label: "cache write", value: formatHuman(tokens.cacheWrite), sub: `${formatTokens(tokens.cacheWrite)} tok`, tone: "base" },
  ]
}

export function sessionUsageModel(report: ReportPayload, layout: DashboardLayout): UsageModel {
  const reported = report.reported
  const cumulative = reported.cumulative
  const window = reported.contextWindowTokens
  const pct = reported.utilizationEstimatedPct
  const utilization: UsageBar | undefined =
    window !== undefined
      ? {
          label: "estimated context",
          bar: barCells(pct !== undefined ? pct / 100 : 0, layout.barWidth),
          value: `${formatHuman(report.totals.estimatedInputTokens)} of ${formatHuman(window)} tok`,
          percent: pct !== undefined ? `${pct.toFixed(1)}%` : undefined,
          tone: toneForUtilization(pct),
        }
      : undefined
  return {
    available: cumulative !== undefined,
    kpis: cumulative ? reportedKpis(cumulative.tokens) : [],
    kv: cumulative
      ? [
          { key: "source", value: cumulative.source, tone: "muted" },
          { key: "captured", value: `${formatClock(cumulative.capturedAt)}Z`, tone: "muted" },
          { key: "kind", value: cumulative.ephemeral ? "ephemeral (live event)" : "durable (per-step sum)", tone: "muted" },
          ...(reported.lastStep
            ? [{ key: "last reply", value: `in ${formatTokens(reported.lastStep.tokens.input)} · out ${formatTokens(reported.lastStep.tokens.output)}`, tone: "muted" as const }]
            : []),
          ...(reported.durableSteps !== undefined
            ? [{ key: "durable steps", value: String(reported.durableSteps), tone: "muted" as const }]
            : []),
        ]
      : [{ key: "status", value: "no provider-reported usage observed yet", tone: "muted" }],
    auxiliary: (reported.auxiliary ?? []).map(aux => ({
      key: aux.source,
      value: `in ${formatTokens(aux.tokens.input)} · out ${formatTokens(aux.tokens.output)} (never summed)`,
    })),
    utilization,
    notes: reported.notes,
  }
}

export function allSessionsUsageModel(stats: GlobalStatsPayload): UsageModel {
  const usage = stats.usage
  if (usage === undefined) {
    return { available: false, kpis: [], kv: [], auxiliary: [], utilization: undefined, notes: stats.notes }
  }
  return {
    available: true,
    kpis: reportedKpis(usage.tokens),
    kv: [
      { key: "sessions with usage", value: String(usage.sessionsWithUsage), tone: "muted" },
      ...(usage.capturedThrough !== undefined
        ? [{ key: "captured through", value: `${formatClock(usage.capturedThrough)}Z`, tone: "muted" as const }]
        : []),
      { key: "rule", value: "sum of each session's LATEST cumulative value — never repeated events", tone: "muted" },
    ],
    auxiliary: [],
    utilization: undefined,
    notes: stats.notes,
  }
}

// ---------------------------------------------------------------------------
// Details tab
// ---------------------------------------------------------------------------

export interface ProseBlock {
  readonly title: string
  readonly lines: readonly string[]
}

/** Wrap every block line to the content width: the fit invariant must hold even without renderer wrapping. */
function wrappedBlock(title: string, lines: readonly string[], layout: DashboardLayout): ProseBlock {
  return { title, lines: lines.flatMap(line => wrapProse(line, layout.contentWidth)) }
}

export function sessionDetails(report: ReportPayload, layout: DashboardLayout): readonly ProseBlock[] {
  const width = layout.contentWidth
  const blocks: ProseBlock[] = [
    {
      title: "Session",
      lines: [
        `id ${elideMiddle(report.sessionID, width - 4)}`,
        `agent ${report.agent} · model ${formatModel(report.model)}`,
        `captured ${new Date(report.capturedAt).toISOString().slice(0, 19).replace("T", " ")}Z`,
      ],
    },
    {
      title: "Estimation (heuristic, local)",
      lines: [
        `~${report.estimation.latinCharsPerToken} chars/tok latin · ~${report.estimation.cjkCharsPerToken} chars/tok CJK · remote calls: ${report.estimation.remoteCalls ? "yes" : "none"}`,
        report.estimation.note,
      ],
    },
    {
      title: "System prompt",
      lines: [
        `${report.system.parts} parts · ${formatTokens(report.system.characters)} chars · ${report.system.cacheHintedParts} cache-hinted · estimated ${formatTokens(report.system.estimatedTokens)} tok`,
        report.system.provenance.note,
      ],
    },
    {
      title: "Messages by role",
      lines: tableLines(rolesTable(report, layout)),
    },
    {
      title: "Messages by part type (* counted only, not token-estimated)",
      lines: tableLines(partTypesTable(report, layout)),
    },
    {
      title: "Largest messages",
      lines: tableLines(largestMessagesTable(report, layout)),
    },
    {
      title: "Retention & errors",
      lines: [
        `sessions tracked ${report.retention.sessionsTracked}/${report.retention.maxSessions} · snapshots ${report.retention.snapshotsForSession}/${report.retention.maxSnapshotsPerSession} (this session) · hook errors ${report.errors.hookErrorCount}`,
        ...(report.errors.lastErrorAt !== undefined
          ? [
              `last hook error ${new Date(report.errors.lastErrorAt).toISOString().slice(0, 19).replace("T", " ")}Z${report.errors.lastErrorCode ? ` · ${report.errors.lastErrorCode}` : ""}`,
            ]
          : []),
      ],
    },
    { title: "Scope", lines: [report.scope.note] },
    { title: "Limits & attribution notes", lines: report.limits.map(limit => `· ${limit}`) },
  ]
  return blocks.map(block => wrappedBlock(block.title, block.lines, layout))
}

export function allSessionsDetails(stats: GlobalStatsPayload, layout: DashboardLayout): readonly ProseBlock[] {
  const blocks: ProseBlock[] = [
    { title: "Locations", lines: tableLines(locationsTable(stats, layout)) },
    {
      title: "Retention",
      lines: [
        `sessions ${stats.retention.sessions} · snapshots ${stats.retention.snapshots} · cap ${stats.retention.maxSessionsPerLocation} sessions/location · max age ${Math.round(stats.retention.maxAgeMs / 3_600_000)}h`,
      ],
    },
    {
      title: "Coverage & limits",
      lines: stats.notes.map(note => `· ${note}`),
    },
  ]
  return blocks.map(block => wrappedBlock(block.title, block.lines, layout))
}
