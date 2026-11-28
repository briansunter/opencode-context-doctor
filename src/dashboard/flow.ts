/**
 * The `/context-doctor` command flow: parse arguments, fetch, and hand the
 * result to a renderer. Pure orchestration - no JSX, no OpenTUI, no SDK, not
 * even as a type - so every branch (stats vs. session, session picker, empty
 * tracker, typed and untyped failures) is unit-testable with plain fakes.
 *
 * The shipped TUI (src/tui.tsx) only supplies the dependencies: the RPC
 * client, the current session, dialog/toast surfaces, and the renderers.
 */
import { parseReportArgs, type FormatOptions } from "./args.ts"
import type { GlobalStatsPayload, ListPayload, ReportPayload } from "../types.ts"

// ---------------------------------------------------------------------------
// Pure flow (testable without a renderer)
// ---------------------------------------------------------------------------

export interface ContextDoctorRpcLike {
  list(): Promise<ListPayload>
  report(sessionID: string): Promise<ReportPayload>
  /** Cross-location aggregate (any location's instance can answer; the database is shared per user). */
  stats(): Promise<GlobalStatsPayload>
}

/**
 * The two dialog interactions the flow needs. Showing and sizing the dashboard
 * is NOT here: that belongs to the renderers (`renderReport`, `renderStats`),
 * which keeps this module free of any UI runtime type.
 */
export interface ReportDialogSurface {
  select<T>(options: {
    title: string
    options: readonly { title: string; value: T; description?: string; category?: string }[]
  }): Promise<T | undefined>
  alert(options: { title: string; message: string }): Promise<void>
}

export interface ReportFlowDeps {
  readonly rpc: ContextDoctorRpcLike
  readonly currentSessionID: () => string | undefined
  readonly dialog: ReportDialogSurface
  readonly renderReport: (report: ReportPayload, options: FormatOptions) => void
  readonly renderStats: (stats: GlobalStatsPayload) => void
  readonly toast: (options: { message: string; variant?: "info" | "success" | "warning" | "error" }) => void
}

export async function runContextDoctor(deps: ReportFlowDeps, args?: string): Promise<void> {
  const options = parseReportArgs(args)
  if (options.stats) {
    let stats: GlobalStatsPayload
    try {
      stats = await deps.rpc.stats()
    } catch (error) {
      deps.toast({ message: `Context Doctor: could not load all-sessions stats - ${errorMessage(error)}`, variant: "error" })
      return
    }
    deps.renderStats(stats)
    return
  }

  let sessionID = deps.currentSessionID()
  if (!sessionID) {
    let list: ListPayload
    try {
      list = await deps.rpc.list()
    } catch (error) {
      deps.toast({ message: `Context Doctor: could not list sessions - ${errorMessage(error)}`, variant: "error" })
      return
    }
    if (list.sessions.length === 0) {
      await deps.dialog.alert({
        title: "Context Doctor",
        message: "No tracked sessions at this location yet. Send a prompt first: snapshots are recorded when the agent loop assembles context.",
      })
      return
    }
    sessionID = await deps.dialog.select({
      title: "Context Doctor: choose a session",
      options: list.sessions.slice(0, 30).map(summary => ({
        title: summary.sessionID,
        description: `${summary.agent} · ${summary.lastMessageCount} msgs · ${summary.snapshotCount} snapshots`,
        value: summary.sessionID,
      })),
    })
    if (!sessionID) return
  }

  let report: ReportPayload
  try {
    report = await deps.rpc.report(sessionID)
  } catch (error) {
    const type = (error as { type?: string } | null)?.type
    const message = errorMessage(error)
    if (type === "unknown_session") {
      await deps.dialog.alert({
        title: "Context Doctor",
        message: `No context snapshot for this session yet. ${message}`,
      })
      return
    }
    deps.toast({ message: `Context Doctor: ${message}`, variant: "error" })
    return
  }
  deps.renderReport(report, parseReportArgs(args))
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === "string" && message.length > 0) return message
  }
  return String(error)
}
