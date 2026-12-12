/**
 * OpenCode V2 server plugin: observational context analytics.
 *
 * What this plugin does:
 * - Observes the `session.hook("context")` event (the assembled system
 *   prompt, messages, tools, and model of the *primary agent loop*) and
 *   records aggregate, content-free estimates per session.
 * - Tracks provider-reported token usage from the public event stream,
 *   filtered to this plugin instance's location (`session.usage.updated` is
 *   cumulative and replaces prior values; `session.usage.recorded` entries
 *   are auxiliary and never summed in).
 * - Persists snapshots to its own SQLite database (worker thread only).
 * - Exposes a typed RPC (src/rpc.ts) for the TUI: session list, full report,
 *   diagnostics, and cross-location statistics.
 *
 * What this plugin never does:
 * - Mutate outgoing requests (the hook callback only reads its event).
 * - Store raw content: only keys, sizes, counts, and estimates are kept.
 * - Make remote calls (no tokenizers, no telemetry).
 * - Call `ctx.tool.list()` (the full catalog) as a substitute for the hook's
 *   direct per-request tool snapshot.
 *
 * This module is wiring only: it connects the host context to the building
 * blocks under ./server/ and the pure layers (analytics/, session/, persist/).
 * Every piece of logic lives in a module that can be tested without a host.
 */
import { Plugin } from "@opencode/plugin"
import { analyzeContextEvent } from "./analytics/context.ts"
import { createPersistence } from "./persist/manager.ts"
import { unavailableGlobalStats } from "./persist/stats.ts"
import { ContextDoctor } from "./rpc.ts"
import { createSnapshotStore } from "./session/store.ts"
import { createHookDiagnostics } from "./server/diagnostics.ts"
import { resolveCanonicalDirectory } from "./server/location.ts"
import { createMcpNameCache } from "./server/mcp-names.ts"
import { parseOptions } from "./server/options.ts"
import { buildSessionReport } from "./server/session-report.ts"
import { applyUsageEvent } from "./server/usage-events.ts"
import { HOOK_ERROR_CODES } from "./shared/error-codes.ts"
import type { CapturedEventData } from "./types.ts"

export { parseOptions, type ResolvedOptions } from "./server/options.ts"

export default Plugin.define({
  id: "context-doctor",
  async setup(ctx) {
    const options = parseOptions(ctx.options)
    const budgets = {
      maxSessionsPerLocation: options.maxSessions,
      maxAgeMs: options.persistMaxAgeMs,
      byteBudgetBytes: options.persistByteBudgetBytes,
    }
    const store = createSnapshotStore({
      maxSessions: options.maxSessions,
      maxSnapshotsPerSession: options.maxSnapshotsPerSession,
      sessionIdleMs: options.sessionIdleMs,
    })
    const diagnostics = createHookDiagnostics()

    // --- disk persistence (own SQLite database, worker-thread only) ---
    // The hook path only ever calls markDirty (O(1)); serialization,
    // compression, and all SQLite statements run in the worker. Hydration
    // is async and live captures always win the load-vs-live race.
    const workspaceID = (ctx.location as { workspaceID?: unknown }).workspaceID
    const persistence = options.persist
      ? createPersistence(store, {
          directory: resolveCanonicalDirectory(ctx.location),
          ...(typeof workspaceID === "string" && workspaceID.length > 0 ? { workspaceID } : {}),
          ...(options.storageDirectory !== undefined ? { storageDirectory: options.storageDirectory } : {}),
          budgets,
          debounceMs: options.persistDebounceMs,
        })
      : undefined
    void persistence?.hydrate()

    // Everything acquired below is released if a later setup step throws: a
    // failed setup returns no cleanup, so nothing else would stop the worker
    // thread, the event subscription or a registration that already exists.
    const controller = new AbortController()
    const acquired: { dispose(): unknown }[] = []
    let timer: ReturnType<typeof setInterval> | undefined
    const release = async () => {
      controller.abort()
      if (timer !== undefined) clearInterval(timer)
      // The cleanup hook is awaited by the host: flush the durable queue
      // (bounded) so a plugin reload does not lose the last captures.
      await persistence?.dispose()
      store.dispose()
      for (const registration of [...acquired].reverse()) {
        // A dispose that throws synchronously must neither stop the others
        // nor replace the setup error being rethrown.
        void Promise.resolve()
          .then(() => registration.dispose())
          .catch(() => {})
      }
    }
    try {
      // MCP server names for the heuristic tool grouping, kept off the hook path.
      // The initial read is bounded so setup cannot hang on a slow registry.
      const mcpNames = createMcpNameCache(() => ctx.mcp.list())
      await mcpNames.ready(2_000)

      // --- public event stream: reported usage (location-filtered) ---
      // A capture is announced only once the typed RPC registration exists.
      let emitCaptured: (input: CapturedEventData) => void = () => {}
      const usageSink = {
        get: (sessionID: string) => store.get(sessionID),
        usageChanged: (sessionID: string) => persistence?.markDirty(sessionID),
      }
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
            try {
              applyUsageEvent(event, ctx.location, usageSink)
            } catch {
              // A malformed event must never break the subscription loop.
            }
          }
        } catch {
          // Aborted or stream failure; cleanup handles teardown.
        }
      })()

      // --- typed RPC for the TUI (location-scoped by the caller) ---
      const rpcRegistration = await ctx.rpc.register(ContextDoctor, {
        list: async () => ({
          sessions: store.list().map(summary => ({
            sessionID: summary.sessionID,
            agent: summary.agent,
            model: summary.model,
            snapshotCount: summary.snapshotCount,
            lastCapturedAt: summary.lastCapturedAt,
            lastEstimatedInputTokens: summary.lastEstimatedInputTokens,
            lastMessageCount: summary.lastMessageCount,
            hookErrorCount: summary.hookErrorCount,
            lastActiveAt: summary.lastActiveAt,
          })),
        }),
        report: (rawInput, context) =>
          buildSessionReport(
            {
              store,
              instanceDirectory: ctx.location.directory,
              fetchMessages: (sessionID, signal) => ctx.session.context({ sessionID }, { signal }),
              fetchModels: signal => ctx.model.list(undefined, { signal }),
            },
            rawInput,
            context,
          ),
        diagnostics: async () => {
          const stats = store.stats()
          const persistenceHealth = persistence === undefined ? undefined : await persistence.refreshHealth()
          return {
            instanceDirectory: ctx.location.directory,
            ...diagnostics.snapshot(),
            sessionsWithSnapshots: stats.sessionsWithSnapshots,
            sessionsWithErrorOnly: stats.sessionsWithErrorOnly,
            maxSessions: store.maxSessions,
            maxSnapshotsPerSession: store.maxSnapshotsPerSession,
            ...(persistenceHealth !== undefined ? { persistence: persistenceHealth } : {}),
          }
        },
        stats: async rawInput => {
          const input = (rawInput ?? {}) as { topN?: unknown }
          const topN =
            typeof input.topN === "number" && Number.isFinite(input.topN)
              ? Math.min(50, Math.max(1, Math.round(input.topN)))
              : 15
          // Without persistence there is no cross-location store to answer from.
          if (persistence === undefined) return unavailableGlobalStats("disabled", budgets, Date.now())
          return persistence.globalStats(topN)
        },
      })
      acquired.push(rpcRegistration)
      emitCaptured = input => {
        void rpcRegistration.events.emit("captured", input).catch(() => {})
      }

      // --- the observational context hook ---
      const hookRegistration = await ctx.session.hook("context", event => {
        diagnostics.recordInvocation()
        try {
          // Read-only: never assign to event.system/messages/tools/options.
          const analysis = analyzeContextEvent(event, {
            mcpServers: mcpNames.names(),
            maxRankedTools: options.maxRankedTools,
            maxLargestMessages: options.maxLargestMessages,
          })
          const result = store.record(analysis)
          if (result.stored) {
            diagnostics.recordStored()
            // O(1) enqueue only: the disk write happens later in the worker.
            persistence?.markDirty(analysis.sessionID)
            emitCaptured({
              sessionID: analysis.sessionID,
              capturedAt: analysis.capturedAt,
              estimatedInputTokens: analysis.totals.estimatedInputTokens,
            })
          }
        } catch {
          // Fixed code only: error text/stack/cause could echo serialized
          // content, and host log capture would persist it. Nothing is logged.
          diagnostics.recordFailure(HOOK_ERROR_CODES[0])
          // Defensive read: the event itself may be malformed enough that even
          // property access throws; the catch path must never throw to the host.
          let sessionID: unknown
          try {
            sessionID = (event as { sessionID?: unknown } | null | undefined)?.sessionID
          } catch {
            sessionID = undefined
          }
          if (typeof sessionID === "string" && sessionID.length > 0) {
            store.recordError(sessionID, HOOK_ERROR_CODES[0])
            persistence?.markDirty(sessionID)
          }
        }
      })

      acquired.push(hookRegistration)

      if (options.mcpRefreshMs > 0) {
        timer = setInterval(() => {
          void mcpNames.refresh()
        }, options.mcpRefreshMs)
        ;(timer as { unref?: () => void }).unref?.()
      }
    } catch (error) {
      await release()
      throw error
    }

    return release
  },
})
