/**
 * The `report` RPC: assemble a session's full report, or explain precisely why
 * there is none.
 *
 * Outcomes, in order:
 *  - `invalid_input`  - no usable session id in the request;
 *  - `unknown_session`/`hook_error` - the session is tracked but every capture
 *    attempt failed (a first-capture failure is never silently dropped);
 *  - `unknown_session`/`no_capture` - this instance never observed a context
 *    assembly for the session (it may live in another location);
 *  - the report payload built from the newest snapshot and its history.
 *
 * Reported-token enrichment degrades independently per source: if the session
 * transcript or the model registry lookup fails, the report is still returned,
 * with the durable fallback or the context window simply absent.
 */
import type { Analysis } from "../analytics/context.ts"
import { buildReported, findContextWindow } from "../session/enrich.ts"
import { buildReportPayload } from "../session/report.ts"
import type { SnapshotStore } from "../session/store.ts"
import { summarizeDurableUsage, USAGE_NOTES } from "../session/usage.ts"
import type { ReportPayload } from "../types.ts"

export type ReportErrorType = "invalid_input" | "unknown_session"

/** Structural subset of the SDK's RPC call context that this handler uses. */
export interface ReportCallContext<TError> {
  readonly signal: AbortSignal
  error(type: ReportErrorType, message: string, data: unknown): TError
}

export interface SessionReportDeps {
  readonly store: SnapshotStore
  /** Location directory this plugin instance is bound to; surfaced in errors to explain routing. */
  readonly instanceDirectory: string
  /** `ctx.session.context({ sessionID })` - the session transcript (durable usage fallback). */
  readonly fetchMessages: (sessionID: string, signal: AbortSignal) => Promise<unknown>
  /** `ctx.model.list()` - the model registry (context-window lookup). */
  readonly fetchModels: (signal: AbortSignal) => Promise<unknown>
}

/**
 * Defensive extraction of per-step assistant usage from `session.context`
 * messages: only assistant messages with a token record count; missing
 * timestamps become 0 and a model is reported as `provider/id` or "".
 */
export function extractAssistantUsage(message: unknown): { tokens?: unknown; createdAt?: number; model?: string } | undefined {
  if (typeof message !== "object" || message === null) return undefined
  const m = message as { type?: unknown; tokens?: unknown; time?: { created?: unknown } | null; model?: { providerID?: unknown; id?: unknown } | null }
  if (m.type !== "assistant") return undefined
  const providerID = typeof m.model?.providerID === "string" ? m.model.providerID : ""
  const modelID = typeof m.model?.id === "string" ? m.model.id : ""
  return {
    tokens: m.tokens,
    createdAt: typeof m.time?.created === "number" ? m.time.created : 0,
    model: providerID && modelID ? `${providerID}/${modelID}` : "",
  }
}

export async function buildSessionReport<TError>(
  deps: SessionReportDeps,
  rawInput: unknown,
  context: ReportCallContext<TError>,
): Promise<ReportPayload | TError> {
  const { store, instanceDirectory } = deps
  const input = (rawInput ?? {}) as { sessionID?: unknown }
  const sessionID = typeof input.sessionID === "string" && input.sessionID.length > 0 ? input.sessionID : undefined
  if (sessionID === undefined) {
    return context.error("invalid_input", "sessionID is required.", { field: "sessionID" })
  }
  const entry = store.get(sessionID)
  if (!entry || entry.snapshots.length === 0) {
    if (entry && entry.errors.count > 0) {
      return context.error(
        "unknown_session",
        `No snapshot stored for this session: ${entry.errors.count} capture attempt(s) failed in this plugin instance (location ${instanceDirectory}).`,
        {
          sessionID,
          reason: "hook_error",
          instanceDirectory,
          hookErrorCount: entry.errors.count,
          ...(entry.errors.lastCode !== undefined ? { lastErrorCode: entry.errors.lastCode } : {}),
        },
      )
    }
    return context.error(
      "unknown_session",
      `No context snapshot for this session in this plugin instance (location ${instanceDirectory}) yet. Snapshots are recorded when the agent loop assembles context in this location; sessions in other locations are tracked by their own instance.`,
      { sessionID, reason: "no_capture", instanceDirectory },
    )
  }
  const analysis: Analysis = entry.snapshots[entry.snapshots.length - 1]!

  // Reported-token enrichment. Each source degrades independently.
  const [messagesResult, modelsResult] = await Promise.allSettled([deps.fetchMessages(sessionID, context.signal), deps.fetchModels(context.signal)])
  const messages = messagesResult.status === "fulfilled" ? (messagesResult.value as readonly unknown[]) : []
  const models = modelsResult.status === "fulfilled" ? ((modelsResult.value as { data?: unknown }).data ?? []) : []
  const durable = summarizeDurableUsage(messages, extractAssistantUsage)
  const contextWindowTokens = findContextWindow(
    Array.isArray(models) ? (models as unknown as Parameters<typeof findContextWindow>[0]) : [],
    analysis.model,
  )
  const reported = buildReported({
    estimatedInputTokens: analysis.totals.estimatedInputTokens,
    usage: entry.usage,
    durable,
    contextWindowTokens,
    usageNotes: USAGE_NOTES,
  })

  return buildReportPayload({
    analysis,
    snapshots: entry.snapshots,
    retention: {
      maxSessions: store.maxSessions,
      maxSnapshotsPerSession: store.maxSnapshotsPerSession,
      sessionsTracked: store.list().length,
      snapshotsForSession: entry.snapshots.length,
    },
    errors: {
      hookErrorCount: entry.errors.count,
      ...(entry.errors.lastAt !== undefined ? { lastErrorAt: entry.errors.lastAt } : {}),
      ...(entry.errors.lastCode !== undefined ? { lastErrorCode: entry.errors.lastCode } : {}),
    },
    reported,
    // The whole retained history: the History tab and `/context-doctor N`
    // bound it on the client. The payload builder's small default (8) cut a
    // 20-snapshot history (and any N above 8) short.
    maxHistoryPoints: store.maxSnapshotsPerSession,
  })
}
