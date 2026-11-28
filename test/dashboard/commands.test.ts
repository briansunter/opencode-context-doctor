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


test("the page size defaults to 20 rows and never drops below 3", () => {
  const deltas: number[] = []
  const pageSizeOf = (pageSize?: () => number) => {
    deltas.length = 0
    const commands = dashboardCommands({ tabs: [{ id: "a" }], current: () => "a", select: () => {}, ...(pageSize ? { pageSize } : {}) }, delta => void deltas.push(delta))
    const page = (bind: string) => {
      new Map(commands.map(command => [command.bind, command.run])).get(bind)!()
      return deltas.at(-1)!
    }
    return [page("pageup"), page("pagedown")]
  }
  assert.deepEqual(pageSizeOf(() => 12), [-12, 12])
  assert.deepEqual(pageSizeOf(() => 1), [-3, 3], "a tiny viewport still pages three rows")
  assert.deepEqual(pageSizeOf(() => -50), [-3, 3])
  assert.deepEqual(pageSizeOf(() => 0), [-3, 3])
  assert.deepEqual(pageSizeOf(() => 12.7), [-12.7, 12.7], "not rounded: the scroller takes rows")
  assert.deepEqual(pageSizeOf(), [-20, 20], "no page size provided: the default")
})

test("tab stepping is a no-op for an empty tab list or an unknown current tab", () => {
  const selected: string[] = []
  const nav = { tabs: [] as { id: string }[], current: () => "nowhere", select: (id: string) => void selected.push(id) }
  const byBind = new Map(dashboardCommands(nav as never, () => {}).map(command => [command.bind, command.run]))
  byBind.get("left")!()
  byBind.get("right")!()
  assert.deepEqual(selected, [])
  nav.tabs.push({ id: "only" })
  byBind.get("left")!()
  byBind.get("right")!()
  assert.deepEqual(selected, [], "an unknown current tab still does nothing")
})

test("a single tab wraps onto itself in both directions", () => {
  const selected: string[] = []
  const byBind = new Map(dashboardCommands({ tabs: [{ id: "only" }], current: () => "only", select: (id: string) => void selected.push(id) }, () => {}).map(command => [command.bind, command.run]))
  byBind.get("left")!()
  byBind.get("right")!()
  assert.deepEqual(selected, ["only", "only"])
})

test("the command set is complete, uniquely bound, and uniformly attributed", () => {
  const tabs = Array.from({ length: 12 }, (_, index) => ({ id: `tab_${index}`, title: `Tab ${index}` }))
  const commands = dashboardCommands({ tabs, current: () => "tab_0", select: () => {} }, () => {})
  assert.equal(commands.length, 10 + tabs.length, "ten fixed bindings plus one per tab")
  assert.equal(new Set(commands.map(command => command.id)).size, commands.length, "ids are unique")
  assert.equal(new Set(commands.map(command => command.bind)).size, commands.length, "binds are unique")
  assert.ok(commands.every(command => command.group === "Context Doctor"))
  assert.ok(commands.every(command => typeof command.run === "function"))
  assert.deepEqual(commands.slice(0, 10).map(command => command.bind), ["up", "down", "pageup", "pagedown", "home", "end", "g", "G", "right", "left"])
  assert.deepEqual(commands.slice(10).map(command => command.bind), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"], "digit binds continue past 9")
  assert.equal(commands.find(command => command.id === "context-doctor.tab.tab_11")!.title, "Open Tab 11 tab")
  assert.deepEqual(
    dashboardCommands({ tabs: [{ id: "bare" }], current: () => "bare", select: () => {} }, () => {}).find(command => command.bind === "1")!.title,
    "Open bare tab",
    "an untitled tab is named by its id",
  )
})

test("every command's id is prefixed with the plugin namespace", () => {
  for (const command of dashboardCommands({ tabs: [{ id: "x" }], current: () => "x", select: () => {} }, () => {})) assert.match(command.id, /^context-doctor\.[a-z.-]+$/)
})
