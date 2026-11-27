/**
 * OpenCode V2 TUI plugin: the `/context-doctor` command.
 *
 * This module is wiring only. It adapts the host (the TUI plugin context:
 * client RPC, session routes, dialog and toast surfaces, the keymap, the
 * theme) to the pure command flow and the dashboard components:
 *
 *   dashboard/flow.ts                      what the command does, step by step
 *   dashboard/commands.ts                  keymap bindings (modal layer)
 *   dashboard/palette.ts                   theme colors
 *   dashboard/shell.tsx                    dialog chrome + primitives
 *   dashboard/session-dashboard.tsx        session report tabs
 *   dashboard/all-sessions-dashboard.tsx   cross-location tabs
 *
 * No LLM calls, no prompts, no transcript injection: the only server
 * interaction is the typed RPC in src/rpc.ts.
 *
 * RPC location scoping: the server plugin instance is bound to its own
 * location, so every RPC call passes an explicit `location`. For a session
 * report that location is the *session's* location (from session info),
 * because `context.location` / the default location can differ from where a
 * session actually lives (for example after it moved).
 */
import type { JSX } from "@opentui/solid"
import { Plugin } from "@opencode/plugin/tui"
import { AllSessionsDashboard } from "./dashboard/all-sessions-dashboard.tsx"
import { sessionDialogPlan } from "./dashboard/dashboard.ts"
import { runContextDoctor, type ContextDoctorRpcLike } from "./dashboard/flow.ts"
import { SessionDashboard } from "./dashboard/session-dashboard.tsx"
import { ContextDoctor } from "./rpc.ts"
import type { GlobalStatsPayload, ListPayload, ReportPayload } from "./types.ts"

// The package's `./tui` surface, unchanged by the split of this module.
export { runContextDoctor, type ContextDoctorRpcLike, type ReportDialogSurface, type ReportFlowDeps } from "./dashboard/flow.ts"
export { dashboardCommands, type DashboardCommands, type DashboardNavigation } from "./dashboard/commands.ts"
export { paletteFrom, type DashboardPalette } from "./dashboard/palette.ts"
export { SessionDashboard } from "./dashboard/session-dashboard.tsx"
export { AllSessionsDashboard } from "./dashboard/all-sessions-dashboard.tsx"


// ---------------------------------------------------------------------------
// Plugin wiring
// ---------------------------------------------------------------------------

export default Plugin.define({
  id: "context-doctor.tui",
  setup(context) {
    const doctorRpc = context.client.rpc(ContextDoctor)

    const currentLocation = () => context.location ?? context.data.location.default()
    /** The report targets the session's own location; fall back to the TUI's. */
    const sessionLocation = async (sessionID: string) => {
      let info = context.data.session.get(sessionID)
      if (!info?.location) {
        try {
          await context.data.session.sync(sessionID)
        } catch {
          // Keep the fallback location.
        }
        info = context.data.session.get(sessionID)
      }
      return info?.location ?? currentLocation()
    }

    const rpc: ContextDoctorRpcLike = {
      list: async () => {
        const output = (await doctorRpc.list({}, { location: currentLocation() })) as unknown as ListPayload
        return output
      },
      report: async sessionID => {
        const output = (await doctorRpc.report({ sessionID }, { location: await sessionLocation(sessionID) })) as unknown as ReportPayload
        return output
      },
      stats: async () => {
        // Any location's instance answers from the shared per-user database.
        const output = (await doctorRpc.stats({ topN: 15 }, { location: currentLocation() })) as unknown as GlobalStatsPayload
        return output
      },
    }

    const showDialog = (render: () => JSX.Element) => {
      context.ui.dialog.show(render)
      context.ui.dialog.set({ size: "xlarge", centered: true })
    }

    let busy = false
    const run = async (args?: string) => {
      if (busy) return
      busy = true
      try {
        await runContextDoctor(
          {
            rpc,
            currentSessionID: () => {
              const route = context.ui.router.current()
              return route.type === "session" ? route.sessionID : undefined
            },
            dialog: {
              select: options => context.ui.dialog.select(options),
              show: (render, onClose) => context.ui.dialog.show(render, onClose),
              set: options => context.ui.dialog.set(options),
              alert: options => context.ui.dialog.alert(options),
            },
            renderReport: (report, formatOptions) => {
              showDialog(() => (
                <SessionDashboard
                  report={report}
                  plan={sessionDialogPlan(formatOptions)}
                  layer={context.keymap.layer}
                  theme={context.theme}
                  themeMode={context.themeMode}
                />
              ))
            },
            renderStats: stats => {
              showDialog(() => (
                <AllSessionsDashboard
                  stats={stats}
                  layer={context.keymap.layer}
                  theme={context.theme}
                  themeMode={context.themeMode}
                />
              ))
            },
            toast: options => context.ui.toast.show(options),
          },
          args,
        )
      } finally {
        busy = false
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "context-doctor.report",
          title: "Context Doctor report",
          description:
            "Context analytics dashboard for the current session: estimated system/message/tool-schema tokens with tabs (Overview/Tools/History/Usage/Details). Arguments: [short|detailed|tools|all] [lastN].",
          group: "Context Doctor",
          palette: true,
          slash: { name: "context-doctor", arguments: true },
          suggested: true,
          run: input => void run(input),
        },
      ],
    }))
  },
})
