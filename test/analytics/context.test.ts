import test from "node:test"
import assert from "node:assert/strict"
import { analyzeContextEvent, groupForToolID, type ContextEventLike } from "../../src/analytics/context.ts"
import { estimateJsonTokens, estimateTextTokens } from "../../src/analytics/estimate.ts"
import { RAW_SECRET, fixtureAnalysis, fixtureEvent } from "../support/fixtures.ts"

const NOW = 1_700_000_000_000

test("system section estimates every text part and counts cache hints", () => {
  const analysis = fixtureAnalysis()
  const expected = estimateTextTokens("You are a coding agent. Follow AGENTS.md instructions.") + estimateTextTokens("Tool catalog preamble follows.")
  assert.equal(analysis.system.estimatedTokens, expected)
  assert.equal(analysis.system.parts, 2)
  assert.equal(analysis.system.cacheHintedParts, 1)
})

test("system provenance is always labeled unavailable, even when freeform metadata exists", () => {
  const analysis = fixtureAnalysis() // fixture includes metadata.source on a part
  assert.equal(analysis.system.provenance.available, false)
  assert.deepEqual(analysis.system.provenance.sources, [])
  assert.match(analysis.system.provenance.note, /unattributed/i)
})

test("roles and part types are aggregated with correct part counts from the first insert", () => {
  const analysis = fixtureAnalysis()
  const roles = Object.fromEntries(analysis.messages.byRole.map(entry => [entry.role, entry]))
  assert.equal(roles.user.messages, 1)
  assert.equal(roles.assistant.messages, 2)
  assert.equal(roles.tool.messages, 1)
  assert.equal(roles.user.parts, 2) // text + media
  const partTypes = Object.fromEntries(analysis.messages.byPartType.map(entry => [entry.partType, entry]))
  assert.equal(partTypes.text.parts, 3) // user text + 2 assistant texts: first insert counts as 1
  assert.equal(partTypes["tool-call"].parts, 1)
  assert.equal(partTypes["tool-result"].parts, 1)
  assert.equal(partTypes.media.parts, 1)
  assert.equal(partTypes.media.countedOnly, true)
  assert.equal(partTypes.media.estimatedTokens, 0)
  // No NaN anywhere in the aggregated buckets.
  for (const entry of analysis.messages.byPartType) {
    assert.ok(Number.isFinite(entry.parts), `parts not finite for ${entry.partType}`)
    assert.ok(Number.isFinite(entry.estimatedTokens))
    assert.ok(Number.isFinite(entry.characters))
  }
})

test("serialized sizes are exact: quotes, backslashes, and payloads beyond 20k are not re-escaped or clamped", () => {
  const tricky = { code: 'he said "hi" \\ back\\slash', path: "a/b" }
  const event = fixtureEvent({
    messages: [
      {
        role: "assistant",
        content: [{ type: "tool-call", id: "c1", name: "bash", input: tricky }],
      } as never,
    ],
    tools: {},
  })
  const analysis = analyzeContextEvent(event, { now: () => 1 })
  const call = analysis.messages.byPartType.find(entry => entry.partType === "tool-call")
  assert.ok(call)
  assert.equal(call.characters, "bash".length + JSON.stringify(tricky).length)

  const big = { blob: "x".repeat(25_000) }
  const bigEvent = fixtureEvent({
    messages: [
      { role: "tool", content: [{ type: "tool-result", id: "c2", name: "read", result: { type: "text", value: big } }] } as never,
    ],
    tools: {},
  })
  const bigAnalysis = analyzeContextEvent(bigEvent, { now: () => 1 })
  const resultPart = bigAnalysis.messages.byPartType.find(entry => entry.partType === "tool-result")
  assert.ok(resultPart)
  assert.equal(resultPart.characters, "read".length + JSON.stringify(big).length)
  assert.ok(resultPart.characters > 25_000)

  // Tool schema character accounting uses the same exact serialization.
  const schemaEvent = fixtureEvent({ messages: [], tools: { t: { description: "d", input: tricky } } })
  const schemaAnalysis = analyzeContextEvent(schemaEvent, { now: () => 1 })
  assert.equal(schemaAnalysis.tools.ranked[0]!.schemaCharacters, JSON.stringify(tricky).length)
})

test("categories split user text, assistant text, reasoning, and tool io", () => {
  const analysis = fixtureAnalysis()
  const categories = Object.fromEntries(analysis.messages.categories.map(entry => [entry.category, entry]))
  assert.ok((categories["user-text"].parts ?? 0) >= 1)
  assert.ok((categories["assistant-text"].parts ?? 0) >= 2)
  assert.equal(categories["reasoning"].parts, 1)
  assert.equal(categories["tool-io"].parts, 2)
  const sum = analysis.messages.categories.reduce((total, entry) => total + entry.estimatedTokens, 0)
  assert.equal(sum, analysis.totals.messageTokens)
})

test("encrypted compaction payloads are counted, never estimated", () => {
  const event = fixtureEvent({
    messages: [
      {
        role: "assistant",
        content: [{ type: "compaction", provider: "anthropic", encrypted: "opaque-payload-123456" }],
      } as never,
    ],
  })
  const analysis = analyzeContextEvent(event, { now: () => NOW })
  const compaction = analysis.messages.byPartType.find(entry => entry.partType === "compaction")
  assert.ok(compaction)
  assert.equal(compaction.countedOnly, true)
  assert.equal(compaction.estimatedTokens, 0)
  assert.equal(compaction.characters, "opaque-payload-123456".length)
})

test("unrecognized part shapes degrade to a counted-only other bucket", () => {
  const event = fixtureEvent({
    messages: [{ role: "user", content: [{ type: "hologram", data: 1 } as never] } as never],
  })
  const analysis = analyzeContextEvent(event, { now: () => NOW })
  const other = analysis.messages.byPartType.find(entry => entry.partType === "hologram")
  assert.ok(other)
  assert.equal(other.countedOnly, true)
})

test("tool schema ranking comes from the request snapshot, sorted descending", () => {
  const analysis = fixtureAnalysis()
  assert.equal(analysis.tools.source, "context-hook-request-snapshot")
  assert.equal(analysis.tools.total, 3)
  const tokens = analysis.tools.ranked.map(tool => tool.estimatedTokens)
  assert.deepEqual([...tokens].sort((a, b) => b - a), tokens)
})

test("Code Mode accounting: catalog text in messages stays out of the tools total", () => {
  // A large instructions-like message plus a tiny tools map. If schema text
  // were double-counted or misattributed, toolTokens would absorb it.
  const catalogText = "tool catalog reference: read(path), bash(command), github_create_issue(owner, repo, title, body). ".repeat(200)
  const event = fixtureEvent({
    messages: [{ role: "user", content: [{ type: "text", text: catalogText }] } as never],
    tools: { read: { description: "Read a file.", input: { type: "object", properties: { path: { type: "string" } } } } },
  })
  const analysis = analyzeContextEvent(event, { now: () => NOW })
  const messageText = analysis.messages.byPartType.find(entry => entry.partType === "text")
  assert.ok(messageText)
  // The whole catalog text lands in the messages bucket (exact expectation, no threshold).
  assert.equal(messageText.estimatedTokens, estimateTextTokens(catalogText))
  assert.equal(analysis.tools.total, 1)
  // Schema footprint is the single description plus its small schema - nowhere near the catalog text.
  assert.equal(analysis.tools.estimatedTokens, estimateTextTokens("Read a file.") + estimateJsonTokens(event.tools.read!.input))
  assert.ok(analysis.tools.estimatedTokens < messageText.estimatedTokens)
  assert.equal(analysis.totals.estimatedInputTokens, analysis.totals.systemTokens + analysis.totals.messageTokens + analysis.totals.toolTokens)
})

test("mcp grouping is a longest-prefix heuristic; builtin tools stay unattributed", () => {
  assert.deepEqual(groupForToolID("github_create_issue", ["github"]), { kind: "mcp-server", name: "github", attribution: "heuristic-prefix" })
  assert.deepEqual(groupForToolID("read", ["github"]), { kind: "other", name: "other", attribution: "none" })
  assert.deepEqual(groupForToolID("open_session_tabs", ["github"]), { kind: "other", name: "other", attribution: "none" })
  assert.deepEqual(groupForToolID("docs_extra_search", ["docs", "docs_extra"]), { kind: "mcp-server", name: "docs_extra", attribution: "heuristic-prefix" })
  assert.deepEqual(groupForToolID("github", ["github"]), { kind: "mcp-server", name: "github", attribution: "heuristic-prefix" })
})

test("groups reflect the configured server names at analysis time", () => {
  const withServers = fixtureAnalysis({ mcpServers: ["github"] })
  const github = withServers.tools.groups.find(group => group.kind === "mcp-server")
  assert.ok(github)
  assert.equal(github.name, "github")
  assert.equal(github.tools, 1)
  const withoutServers = analyzeContextEvent(fixtureEvent(), { now: () => NOW })
  assert.equal(withoutServers.tools.groups.length, 1)
  assert.equal(withoutServers.tools.groups[0]!.kind, "other")
})

test("per-tool transcript io is ranked separately from the schema footprint", () => {
  const base = fixtureAnalysis()
  // Same schema footprint, more transcript io: schema total must not move.
  const bigger = fixtureAnalysis({
    event: fixtureEvent({
      messages: [
        ...(fixtureEvent().messages as ContextEventLike["messages"]),
        {
          role: "tool",
          content: [
            { type: "tool-result", id: "call_2", name: "bash", result: { type: "text", value: "x".repeat(4_000) } },
          ],
        } as never,
      ],
    }),
  })
  assert.equal(bigger.tools.estimatedTokens, base.tools.estimatedTokens)
  assert.ok(bigger.tools.io.estimatedTokens > base.tools.io.estimatedTokens)
  assert.ok(bigger.tools.io.totalResults > base.tools.io.totalResults)

  const io = base.tools.io
  assert.equal(io.totalCalls, 1)
  assert.equal(io.totalResults, 1)
  const read = io.ranked.find(entry => entry.name === "read")
  assert.ok(read)
  assert.equal(read.calls, 1)
  assert.equal(read.results, 1)
  assert.equal(read.estimatedTokens, read.estimatedCallTokens + read.estimatedResultTokens)
  assert.match(io.note, /subset of the messages total/)
})

test("privacy: analyses store keys and sizes, never raw content", () => {
  const analysis = fixtureAnalysis()
  const serialized = JSON.stringify(analysis)
  assert.ok(!serialized.includes(RAW_SECRET))
  assert.ok(!serialized.includes("Read a file from the local filesystem.")) // tool description text
  assert.ok(!serialized.includes("/etc/app.conf")) // tool input content
  assert.ok(!serialized.includes("Please read the config.")) // message text
  assert.ok(serialized.includes("github_create_issue")) // tool ids (keys) are kept
})

test("analysis is observational: the event object is not mutated", () => {
  const event = fixtureEvent()
  const before = JSON.stringify(event)
  analyzeContextEvent(event, { now: () => NOW })
  assert.equal(JSON.stringify(event), before)
})

test("capturedAt comes from the injected clock and metadata is labeled", () => {
  const analysis = analyzeContextEvent(fixtureEvent(), { now: () => 123_456 })
  assert.equal(analysis.capturedAt, 123_456)
  assert.equal(analysis.estimation.method, "heuristic-local")
  assert.equal(analysis.estimation.remoteCalls, false)
  assert.deepEqual(analysis.scope.kinds, ["primary"])
  assert.ok(analysis.limits.length >= 5)
})

// ---------------------------------------------------------------------------
// bounds, malformed shapes, and part types the default fixture never carries
// ---------------------------------------------------------------------------

test("ranking bounds limit what is LISTED, never what is COUNTED", () => {
  const tools = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`tool_${String(index).padStart(2, "0")}`, { description: "d".repeat(40 + index * 10), input: { type: "object" } }]))
  const event = fixtureEvent({ tools })
  const unbounded = analyzeContextEvent(event, { now: () => NOW, maxRankedTools: 50 })
  const bounded = analyzeContextEvent(event, { now: () => NOW, maxRankedTools: 3 })
  assert.equal(unbounded.tools.total, 30)
  assert.equal(unbounded.tools.ranked.length, 30)
  assert.equal(bounded.tools.total, 30, "the total still counts every tool in the request")
  assert.equal(bounded.tools.ranked.length, 3)
  assert.deepEqual(bounded.tools.ranked.map(tool => tool.id), ["tool_29", "tool_28", "tool_27"], "the most expensive tools are the ones kept")
  assert.equal(bounded.tools.estimatedTokens, unbounded.tools.estimatedTokens, "the schema total is unaffected by the ranking bound")
  assert.equal(bounded.tools.groups.length, unbounded.tools.groups.length, "grouping covers all tools, not only the ranked ones")
})

test("the default ranking bound is 12 and the per-tool transcript I/O ranking obeys it too", () => {
  const messages = Array.from({ length: 15 }, (_, index) => ({ role: "assistant", content: [{ type: "tool-call", id: `c_${index}`, name: `tool_${String(index).padStart(2, "0")}`, input: { note: "x".repeat(100 * (index + 1)) } }] } as never))
  const analysis = analyzeContextEvent(fixtureEvent({ messages, tools: {} }), { now: () => NOW })
  assert.equal(analysis.tools.ranked.length, 0, "no schemas in the request")
  assert.equal(analysis.tools.io.ranked.length, 12, "the default bound")
  assert.deepEqual(analysis.tools.io.ranked.slice(0, 3).map(entry => entry.name), ["tool_14", "tool_13", "tool_12"])
  const wide = analyzeContextEvent(fixtureEvent({ messages, tools: {} }), { now: () => NOW, maxRankedTools: 15 })
  assert.equal(wide.tools.io.ranked.length, 15)
  assert.equal(wide.tools.io.estimatedTokens, analysis.tools.io.estimatedTokens, "I/O totals count every call, ranked or not")
  assert.equal(analysis.tools.io.totalCalls, 15)
})

test("maxLargestMessages bounds the largest-messages list to the biggest ones", () => {
  const messages = Array.from({ length: 8 }, (_, index) => ({ role: "user", content: [{ type: "text", text: "x".repeat(200 * (index + 1)) }] } as never))
  const analysis = analyzeContextEvent(fixtureEvent({ messages, tools: {} }), { now: () => NOW, maxLargestMessages: 2 })
  assert.deepEqual(analysis.messages.largest.map(message => message.index), [7, 6], "the two biggest, largest first")
  assert.equal(analyzeContextEvent(fixtureEvent({ messages, tools: {} }), { now: () => NOW }).messages.largest.length, 5, "the default bound is 5")
  assert.equal(analyzeContextEvent(fixtureEvent({ messages, tools: {} }), { now: () => NOW, maxLargestMessages: 0 }).messages.largest.length, 0)
})

test("a missing or non-object tools map yields an empty tools section", () => {
  for (const tools of [undefined, null, 5, "text", []]) {
    const analysis = analyzeContextEvent(fixtureEvent({ tools: tools as never }), { now: () => NOW })
    assert.equal(analysis.tools.total, 0)
    assert.equal(analysis.tools.estimatedTokens, 0)
    assert.deepEqual(analysis.tools.ranked, [])
    assert.deepEqual(analysis.tools.groups, [])
  }
})

test("non-array system and message lists are treated as empty", () => {
  for (const bad of [undefined, null, "text", 5, {}]) {
    const analysis = analyzeContextEvent(fixtureEvent({ system: bad as never, messages: bad as never, tools: {} }), { now: () => NOW })
    assert.equal(analysis.system.parts, 0)
    assert.equal(analysis.messages.total, 0)
    assert.equal(analysis.totals.estimatedInputTokens, 0)
  }
})

test("malformed entries inside the lists are counted but never estimated", () => {
  const analysis = analyzeContextEvent(
    fixtureEvent({
      system: [null, 5, { text: 7 }, { text: "ok" }] as never,
      messages: [null, 5, { role: 7 }, { content: "not-an-array" }, { role: "user", content: [null, 5, {}] }] as never,
      tools: {},
    }),
    { now: () => NOW },
  )
  assert.equal(analysis.system.parts, 4, "every system entry counts as a part")
  assert.equal(analysis.system.estimatedTokens, estimateTextTokens("ok"), "only real text is estimated")
  assert.equal(analysis.system.characters, 2)
  assert.equal(analysis.messages.total, 5)
  const unknown = analysis.messages.byRole.find(entry => entry.role === "unknown")!
  assert.equal(unknown.messages, 4, "a message without a string role is 'unknown'")
  assert.equal(unknown.parts, 0, "only entries with a real parts array contribute parts")
  const user = analysis.messages.byRole.find(entry => entry.role === "user")!
  assert.deepEqual([user.messages, user.parts], [1, 3])
  const other = analysis.messages.byPartType.find(entry => entry.partType === "other")!
  assert.equal(other.parts, 3)
  assert.equal(other.countedOnly, true)
  assert.equal(other.estimatedTokens, 0)
  assert.ok(Number.isFinite(other.characters))
})

test("known roles keep their display order; unknown roles follow alphabetically", () => {
  const text = (role: string) => ({ role, content: [{ type: "text", text: "hi" }] } as never)
  const analysis = analyzeContextEvent(fixtureEvent({ messages: [text("zebra"), text("user"), text("alpha"), text("assistant"), text("beta"), text("tool")], tools: {} }), { now: () => NOW })
  assert.deepEqual(analysis.messages.byRole.map(entry => entry.role), ["user", "assistant", "tool", "alpha", "beta", "zebra"])
})

test("an absent model variant is not reported as the string 'undefined'", () => {
  const analysis = analyzeContextEvent(fixtureEvent({ model: { providerID: "p", id: "m" } }), { now: () => NOW })
  assert.equal(analysis.model.providerID, "p")
  assert.equal(analysis.model.id, "m")
  assert.equal(analysis.model.variant, undefined)
  assert.equal("variant" in JSON.parse(JSON.stringify(analysis.model)), false, "it does not survive serialization as a key")
})

test("media payload sizes are measured from whichever source field is present", () => {
  const media = (source: unknown) => fixtureEvent({ messages: [{ role: "user", content: [{ type: "media", media: { source } }] } as never], tools: {} })
  const characters = (source: unknown) => analyzeContextEvent(media(source), { now: () => NOW }).messages.byPartType.find(entry => entry.partType === "media")!.characters
  assert.equal(characters({ type: "url", url: "https://example.com/a.png" }), "https://example.com/a.png".length)
  assert.equal(characters({ type: "base64", data: "AAAA" }), 4, "a string payload counts its characters")
  assert.equal(characters({ type: "bytes", data: [1, 2, 3] }), 3, "a byte-array payload counts its elements")
  assert.equal(characters({ type: "ref", id: "file_123" }), "file_123".length)
  assert.equal(characters({ type: "none" }), 0)
  assert.equal(characters(undefined), 0)
  for (const source of [{ type: "url", url: "https://example.com/a.png" }, { type: "none" }]) {
    const part = analyzeContextEvent(media(source), { now: () => NOW }).messages.byPartType.find(entry => entry.partType === "media")!
    assert.equal(part.estimatedTokens, 0, "media is counted by size, never token-estimated")
    assert.equal(part.countedOnly, true)
  }
})

test("encrypted payloads are counted by length; their plain-text variants are estimated", () => {
  const withPart = (part: unknown) => analyzeContextEvent(fixtureEvent({ messages: [{ role: "assistant", content: [part] } as never], tools: {} }), { now: () => NOW }).messages.byPartType
  const encryptedReasoning = withPart({ type: "reasoning", encrypted: "opaque-payload-123456" }).find(entry => entry.partType === "reasoning")!
  assert.equal(encryptedReasoning.countedOnly, true)
  assert.equal(encryptedReasoning.estimatedTokens, 0)
  assert.equal(encryptedReasoning.characters, "opaque-payload-123456".length)
  assert.equal(encryptedReasoning.note, "encrypted payload; length only")
  const plainReasoning = withPart({ type: "reasoning", text: "thinking hard" }).find(entry => entry.partType === "reasoning")!
  assert.equal(plainReasoning.countedOnly, false)
  assert.equal(plainReasoning.estimatedTokens, estimateTextTokens("thinking hard"))
  const plainCompaction = withPart({ type: "compaction", text: "summary of earlier turns" }).find(entry => entry.partType === "compaction")!
  assert.equal(plainCompaction.estimatedTokens, estimateTextTokens("summary of earlier turns"))
  const encryptedCompaction = withPart({ type: "compaction", encrypted: "c".repeat(20) }).find(entry => entry.partType === "compaction")!
  assert.deepEqual([encryptedCompaction.estimatedTokens, encryptedCompaction.characters, encryptedCompaction.countedOnly], [0, 20, true])
  const effort = withPart({ type: "effort" }).find(entry => entry.partType === "effort")!
  assert.deepEqual([effort.estimatedTokens, effort.characters, effort.countedOnly, effort.note], [0, 0, false, "structural marker"])
})

test("tool results are measured from their text value, or from the raw result when it has no wrapper", () => {
  const withResult = (result: unknown) => analyzeContextEvent(fixtureEvent({ messages: [{ role: "tool", content: [{ type: "tool-result", id: "c", name: "read", result }] } as never], tools: {} }), { now: () => NOW }).messages.byPartType.find(entry => entry.partType === "tool-result")!
  const wrapped = withResult({ type: "text", value: "file contents" })
  assert.equal(wrapped.characters, "read".length + JSON.stringify("file contents").length, "only the value inside the wrapper is measured")
  assert.equal(wrapped.estimatedTokens, estimateTextTokens("read") + estimateJsonTokens("file contents"))
  const raw = withResult({ rows: 3, ok: true })
  assert.equal(raw.characters, "read".length + JSON.stringify({ rows: 3, ok: true }).length)
  const unnamed = analyzeContextEvent(fixtureEvent({ messages: [{ role: "tool", content: [{ type: "tool-result", id: "c", result: "x" }] } as never], tools: {} }), { now: () => NOW }).tools.io.ranked[0]!
  assert.equal(unnamed.name, "(unnamed)", "a nameless tool is still attributed, under a fixed label")
})

test("a cyclic tool input is sized without throwing", () => {
  const input: Record<string, unknown> = { path: "/etc/app.conf" }
  input.self = input
  const analysis = analyzeContextEvent(fixtureEvent({ messages: [{ role: "assistant", content: [{ type: "tool-call", id: "c", name: "bash", input }] } as never], tools: {} }), { now: () => NOW })
  const call = analysis.messages.byPartType.find(entry => entry.partType === "tool-call")!
  assert.ok(call.characters > 0)
  assert.ok(Number.isFinite(call.estimatedTokens))
})

test("regression: a tool schema with properties: null is counted, never fails the whole capture", () => {
  const analysis = analyzeContextEvent(
    fixtureEvent({ tools: { odd: { description: "odd schema", input: { type: "object", properties: null } } } as never }),
    { mcpServers: [] },
  )
  const tool = analysis.tools.ranked.find(entry => entry.id === "odd")
  assert.ok(tool, "the tool is analyzed")
  assert.equal(tool!.schemaProperties, 0)
})

test("a tool schema whose properties is an array counts zero properties", () => {
  const analysis = analyzeContextEvent(
    fixtureEvent({ tools: { odd: { description: "odd", input: { type: "object", properties: ["a", "b"] } } } as never }),
    { mcpServers: [] },
  )
  assert.equal(analysis.tools.ranked.find(entry => entry.id === "odd")!.schemaProperties, 0)
})

test("each tool input, tool result and tool schema is serialized once per capture", () => {
  const counts = { input: 0, result: 0, schema: 0 }
  const counted = (key: keyof typeof counts, value: unknown) => ({ toJSON: () => (counts[key] += 1, value) })
  analyzeContextEvent(
    fixtureEvent({
      messages: [
        { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", input: counted("input", { path: "/a" }) }] },
        { role: "tool", content: [{ type: "tool-result", id: "c1", name: "read", result: { type: "json", value: counted("result", { ok: true }) } }] },
      ] as never,
      tools: { read: { description: "read a file", input: counted("schema", { type: "object", properties: { path: { type: "string" } } }) } } as never,
    }),
    { mcpServers: [] },
  )
  assert.deepEqual(counts, { input: 1, result: 1, schema: 1 })
})

test("a shared (non-cyclic) sub-object is estimated in full, consistent with its measured size", () => {
  const shared = { description: "x".repeat(400) }
  const input = { type: "object", properties: { a: shared, b: shared } }
  const analysis = analyzeContextEvent(fixtureEvent({ tools: { dup: { description: "", input } } as never }), { mcpServers: [] })
  const tool = analysis.tools.ranked.find(entry => entry.id === "dup")!
  assert.equal(tool.schemaCharacters, JSON.stringify(input).length)
  assert.equal(tool.estimatedTokens, estimateTextTokens(JSON.stringify(input)), "both copies count, as the request carries both")
})
