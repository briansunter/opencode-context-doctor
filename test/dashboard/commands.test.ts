/**
 * Dashboard keymap commands (src/dashboard/commands.ts): scroll deltas, tab
 * stepping with wrap-around, digit bindings, and stable command ids.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { dashboardCommands } from "../../src/dashboard/commands.ts"

test("dashboard commands scroll with expected deltas, including a custom page size", () => {
  const deltas: number[] = []
  const commands = dashboardCommands(
    { tabs: [{ id: "overview" }, { id: "tools" }], current: () => "overview", select: () => {}, pageSize: () => 12 },
    (delta: number) => deltas.push(delta),
  )
  const byBind = new Map(commands.map(command => [command.bind, command.run]))
  for (const bind of ["up", "down", "pageup", "pagedown", "home", "end", "g", "G"]) assert.ok(byBind.has(bind), `missing bind ${bind}`)
  byBind.get("up")!()
  byBind.get("down")!()
  byBind.get("pageup")!()
  byBind.get("pagedown")!()
  byBind.get("home")!()
  byBind.get("end")!()
  byBind.get("g")!()
  byBind.get("G")!()
  assert.deepEqual(deltas, [-1, 1, -12, 12, -1_000_000, 1_000_000, -1_000_000, 1_000_000])
  for (const command of commands) {
    assert.equal(command.group, "Context Doctor")
    assert.ok(command.id.startsWith("context-doctor."))
  }
})

test("dashboard commands switch tabs with digits and wrap around with left/right", () => {
  const selected: string[] = []
  let current = "overview"
  const nav = {
    tabs: [
      { id: "overview", title: "Overview" },
      { id: "tools", title: "Tools" },
      { id: "history", title: "History" },
      { id: "usage", title: "Usage" },
      { id: "details", title: "Details" },
    ],
    current: () => current,
    select: (id: string) => {
      current = id
      selected.push(id)
    },
  }
  const commands = dashboardCommands(nav, () => {})
  const byBind = new Map(commands.map(command => [command.bind, command.run]))

  byBind.get("2")!()
  byBind.get("right")!()
  byBind.get("right")!()
  byBind.get("right")!()
  byBind.get("right")!() // wraps back to overview
  byBind.get("left")!()  // wraps back to details
  assert.deepEqual(selected, ["tools", "history", "usage", "details", "overview", "details"])

  // Digit commands exist for every tab and carry stable ids.
  const digitCommands = commands.filter(command => command.id.startsWith("context-doctor.tab.") && /^\d$/.test(command.bind))
  assert.deepEqual(digitCommands.map(command => command.id), [
    "context-doctor.tab.overview",
    "context-doctor.tab.tools",
    "context-doctor.tab.history",
    "context-doctor.tab.usage",
    "context-doctor.tab.details",
  ])
  assert.deepEqual(digitCommands.map(command => command.bind), ["1", "2", "3", "4", "5"])
})

