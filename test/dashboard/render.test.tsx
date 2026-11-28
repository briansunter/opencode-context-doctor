/**
 * Isolated-renderer verification of the dashboard dialog.
 *
 * Mounts the real components on an offscreen OpenTUI test renderer (no TTY,
 * no host app) and asserts on captured character frames: the dashboard
 * renders, tabs switch through the modal keymap layer commands, narrow
 * terminals never clip horizontally, and the layer is registered once per
 * mount (bindings exist only while the dialog is mounted - the host removes
 * the layer when the component is disposed).
 *
 * Every tab switch goes through the shared harness's `switchTab`, which fails
 * loudly if the frame did not change (see test/support/render.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { AllSessionsDashboard } from "../../src/dashboard/all-sessions-dashboard.tsx"
import { SessionDashboard } from "../../src/dashboard/session-dashboard.tsx"
import { sessionDialogPlan } from "../../src/dashboard/dashboard.ts"
import { fixtureReport, fixtureStats } from "../support/fixtures.ts"
import { mountDashboard, type TerminalSize } from "../support/render.ts"

const DEFAULT_SIZE: TerminalSize = { width: 100, height: 32 }

function mountSession(options: Partial<TerminalSize> & { mode?: "overview" | "tools" } = {}) {
  const plan = sessionDialogPlan(options.mode === "tools" ? { mode: "tools" } : {})
  return mountDashboard(layer => <SessionDashboard report={fixtureReport()} plan={plan} layer={layer} />, {
    width: options.width ?? DEFAULT_SIZE.width,
    height: options.height ?? DEFAULT_SIZE.height,
  })
}

function mountAllSessions(size: TerminalSize = DEFAULT_SIZE) {
  return mountDashboard(layer => <AllSessionsDashboard stats={fixtureStats()} layer={layer} />, size)
}

test("session dashboard renders header, tab bar, KPI row, and composition bars", async () => {
  const mounted = await mountSession()
  const report = fixtureReport()
  const frame = mounted.frame()
  for (const expected of [
    "Context Doctor",
    "Overview",
    "Tools",
    "History",
    "Usage",
    "Details",
    "est. input",
    "context",
    "messages",
    "model",
    "Estimated input by section",
    "system",
    "tool schemas",
    "1-5 tabs",
    "esc close",
  ]) {
    assert.ok(frame.includes(expected), `frame missing "${expected}"`)
  }
  // Bars use block cells, not ascii hashes.
  assert.ok(frame.includes("█"), "block bar cells missing")
  assert.ok(!frame.includes("##########"), "old ascii bars must not appear")
  // Utilization KPI shows the fixture's estimate/window percentage.
  const expectedPct = `${report.reported.utilizationEstimatedPct!.toFixed(1)}%`
  assert.ok(frame.includes(expectedPct), `context utilization ${expectedPct} missing`)
  await mounted.dispose()
})

test("modal layer registers once, is modal, and stays single across tab switches", async () => {
  const mounted = await mountSession()
  const layer = mounted.collector.factories[0]!()
  assert.equal(layer.mode, "modal")
  const commands = mounted.commands()
  assert.ok(commands.some(command => command.bind === "escape" || command.id === "context-doctor.tab.tools"))
  await mounted.switchTab("2")
  assert.equal(mounted.collector.factories.length, 1, "tab switches must not re-register layers")
  await mounted.dispose()
})

test("tabs switch through digit and arrow commands and render their content", async () => {
  const mounted = await mountSession()
  const frame0 = mounted.frame()
  assert.ok(frame0.includes("▌1 Overview"), "active tab indicator missing")

  // Digit "2" -> Tools tab: schema table appears.
  const toolsFrame = await mounted.switchTab("2")
  assert.ok(toolsFrame.includes("▌2 Tools"), "active tab did not move to Tools")
  assert.ok(toolsFrame.includes("Tool schemas in the request"), "tools section missing")
  assert.ok(toolsFrame.includes("github_create_issue"), "ranked tool row missing")

  // Arrow right -> History tab.
  assert.ok((await mounted.switchTab("right", { expect: "▌3" })).includes("Snapshot history"), "history section missing")

  // Arrow right -> Usage tab: provider-reported KPIs appear.
  const usageFrame = await mounted.switchTab("right", { expect: "▌4" })
  assert.ok(usageFrame.includes("Provider-reported usage"), "usage section missing")
  assert.ok(usageFrame.includes("190k"), "cumulative input KPI missing")

  // "5" -> Details tab: caveats present, no wall of text on other tabs.
  const detailsFrame = await mounted.switchTab("5")
  assert.ok(detailsFrame.includes("Estimation (heuristic, local)"), "estimation details missing")
  // The limits block sits below the fold: jump to the bottom and verify its
  // content scrolled into view (and the top scrolled out).
  const bottomFrame = await mounted.run("end")
  assert.ok(bottomFrame.includes("unattributed"), "limits content missing after scrolling to bottom")
  assert.ok(!bottomFrame.includes("id ses_test"), "jump-to-bottom must scroll the session block out of view")
  await mounted.dispose()
})

test("'tools' argument opens directly on the Tools tab", async () => {
  const mounted = await mountSession({ mode: "tools" })
  const frame = mounted.frame()
  assert.ok(frame.includes("▌2 Tools"), "tools mode must start on the Tools tab")
  assert.ok(frame.includes("github_create_issue"))
  await mounted.dispose()
})

test("narrow terminals never clip horizontally (46 columns)", async () => {
  const mounted = await mountSession({ width: 46, height: 30 })
  for (const tabBind of ["1", "2", "3", "4", "5"]) {
    const frame = await mounted.switchTab(tabBind)
    for (const line of frame.split("\n").map(line => line.replace(/\s+$/, ""))) {
      assert.ok(line.length <= 46, `clipped line (${line.length} > 46): "${line}"`)
    }
  }
  await mounted.dispose()
})

test("resizing adapts the layout without remounting", async () => {
  const mounted = await mountSession({ width: 100, height: 32 })
  await mounted.resize({ width: 58, height: 24 })
  const frame = mounted.frame()
  for (const line of mounted.lines()) {
    assert.ok(line.length <= 58, `clipped line after resize (${line.length} > 58): "${line}"`)
  }
  assert.ok(frame.includes("est. input"), "KPIs must survive resize")
  assert.equal(mounted.collector.factories.length, 1, "a resize must not re-register the keymap layer")
  await mounted.dispose()
})

test("long prose wraps instead of overflowing", async () => {
  const mounted = await mountSession({ width: 64, height: 40 })
  const frame = await mounted.switchTab("5")
  for (const line of frame.split("\n").map(line => line.replace(/\s+$/, ""))) {
    assert.ok(line.length <= 64, `details line clipped (${line.length} > 64): "${line}"`)
  }
  await mounted.dispose()
})

test("every session tab renders distinct, non-empty content at each layout tier", async () => {
  // Wider than the single-tab checks above: all five tabs x three tiers, and no
  // two tabs may render the same frame (a stale tab body is the symptom of a
  // broken tab switch or a body dispatch that falls through to the default).
  for (const size of [
    { width: 46, height: 30 },
    { width: 76, height: 30 },
    { width: 110, height: 34 },
  ]) {
    const mounted = await mountSession(size)
    const frames = new Map<string, string>()
    for (const bind of ["1", "2", "3", "4", "5"]) {
      const frame = await mounted.switchTab(bind)
      assert.ok(frame.trim().length > 0, `tab ${bind} rendered an empty frame at ${size.width} columns`)
      frames.set(bind, frame.split("\n").map(line => line.replace(/\s+$/, "")).join("\n"))
    }
    const distinct = new Set(frames.values())
    assert.equal(distinct.size, 5, `tabs rendered duplicate frames at ${size.width} columns`)
    await mounted.dispose()
  }
})

test("all-sessions dashboard renders coverage badge, KPIs, and its tabs", async () => {
  const mounted = await mountAllSessions()
  const frame = mounted.frame()
  for (const expected of ["Context Doctor · all sessions", "captured only", "Overview", "Sessions", "avg latest", "peak"]) {
    assert.ok(frame.includes(expected), `frame missing "${expected}"`)
  }
  const sessionsFrame = await mounted.switchTab("3")
  assert.ok(sessionsFrame.includes("Newest sessions"), "sessions tab missing")
  await mounted.dispose()
})

test("all-sessions dashboard switches every tab without clipping", async () => {
  const mounted = await mountAllSessions({ width: 110, height: 34 })
  const seen = new Set<string>()
  for (const [bind, expected] of [
    ["1", "Estimated context by model"],
    ["2", "Tool schema footprint"],
    ["3", "Newest sessions"],
    ["4", "Provider-reported usage totals"],
    ["5", "Locations"],
  ] as const) {
    const frame = await mounted.switchTab(bind)
    const normalized = frame.split("\n").map(line => line.replace(/\s+$/, "")).join("\n")
    assert.ok(normalized.includes(expected), `all-sessions tab ${bind} is missing "${expected}"`)
    seen.add(normalized)
  }
  assert.equal(seen.size, 5, "every all-sessions tab must render distinct content")
  await mounted.dispose()
})

test("all-sessions unavailable state renders a clear message, not a broken dashboard", async () => {
  const stats = { ...fixtureStats(), available: false, reason: "disabled" }
  const mounted = await mountDashboard(layer => <AllSessionsDashboard stats={stats} layer={layer} />, { width: 80, height: 20 })
  const unwrapped = mounted.frame().split("\n").join(" ").replace(/\s+/g, " ")
  assert.ok(unwrapped.includes("Unavailable: disabled"), "unavailable reason missing")
  assert.ok(unwrapped.includes("disk persistence is not active"), "guidance text missing")
  // The unavailable view is static: it registers no modal keymap layer and has no tabs.
  assert.equal(mounted.collector.factories.length, 0)
  await mounted.dispose()
})

// ---------------------------------------------------------------------------
// states the default fixtures never reach
// ---------------------------------------------------------------------------

const flattened = (frame: string) => frame.split("\n").join(" ").replace(/\s+/g, " ")

test("the Usage tab without a context-window limit says so instead of inventing a utilization", async () => {
  const base = fixtureReport()
  const report = { ...base, reported: { ...base.reported, contextWindowTokens: undefined, contextWindowSource: "none" as const, utilizationEstimatedPct: undefined } }
  const mounted = await mountDashboard(layer => <SessionDashboard report={report} plan={sessionDialogPlan({})} layer={layer} />, DEFAULT_SIZE)
  try {
    const overview = flattened(mounted.frame())
    // The KPI cell renders its label, value, and sub on separate rows.
    assert.ok(overview.includes("window unknown"), "the Overview KPI's sub-label admits the window is unknown")
    assert.ok(overview.includes("n/a"), "…and its value is n/a rather than a percentage")
    // (The Overview's composition bars do show percentages, but those are shares
    // of the estimated input - a different denominator from utilization.)
    const usage = flattened(await mounted.switchTab("4"))
    assert.ok(usage.includes("Context-window limit unavailable from the model registry; utilization not computed."))
    assert.ok(!usage.includes("%"), "no utilization percentage anywhere on the Usage tab, where only utilization would produce one")
    assert.ok(usage.includes("cache read"), "the provider-reported totals themselves are still shown")
  } finally {
    await mounted.dispose()
  }
})

test("the Usage tab with no provider-reported usage shows a status row and no token KPIs", async () => {
  const base = fixtureReport()
  const report = { ...base, reported: { available: false, contextWindowSource: "none" as const, notes: [] } }
  const mounted = await mountDashboard(layer => <SessionDashboard report={report} plan={sessionDialogPlan({})} layer={layer} />, DEFAULT_SIZE)
  try {
    const usage = flattened(await mounted.switchTab("4"))
    assert.ok(usage.includes("Provider-reported usage (actual counts, not estimates)"), "the tab explains what it would show")
    assert.ok(usage.includes("no provider-reported usage observed yet"), "…and that nothing was observed")
    for (const kpi of ["cache read", "cache write", "last reply", "durable steps"]) assert.ok(!usage.includes(kpi), `no ${kpi} KPI without usage`)
    for (const line of usage.split("  ")) assert.ok(!/NaN|undefined/.test(line))
  } finally {
    await mounted.dispose()
  }
})

test("the all-sessions Usage tab without any observed usage says so", async () => {
  const stats = { ...fixtureStats() }
  delete (stats as { usage?: unknown }).usage
  const mounted = await mountDashboard(layer => <AllSessionsDashboard stats={stats} layer={layer} />, DEFAULT_SIZE)
  try {
    const usage = flattened(await mounted.switchTab("4"))
    assert.ok(usage.includes("No sessions observed with provider-reported usage yet."))
    assert.ok(!usage.includes("cache read"))
  } finally {
    await mounted.dispose()
  }
})
