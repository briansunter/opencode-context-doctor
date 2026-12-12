/**
 * Pure persistence-row logic (src/persist/worker-core.ts).
 *
 * The worker shell (open SQLite, transactions, the message loop) is covered by
 * the real-worker integration tests; this suite covers the decisions the shell
 * delegates to, in-process:
 *
 *  - `classify`: the ONLY place a driver error becomes a code. Error text can
 *    echo paths and serialized content, so the result must always be a member
 *    of the fixed PERSIST_ERROR_CODES vocabulary, for any input.
 *  - the schema: static invariants that SQLite would otherwise only report at
 *    runtime, inside the worker, as a generic "flush-failed".
 *  - `deriveSessionRow` / `decodeHydratedRow`: the flush/hydrate codec,
 *    including the activity-timestamp guard against stale writers.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { gzipSync, gunzipSync } from "node:zlib"
import {
  DDL,
  GLOBAL_STATS_LOCATION_SQL,
  GLOBAL_STATS_SESSION_SQL,
  HEALTH_TOTALS_SQL,
  HYDRATE_SQL,
  LOCATION_DIRECTORIES_SQL,
  MAX_TOOL_ENTRIES,
  READ_META_SQL,
  WRITE_META_SQL,
  RETENTION_BYTE_BUDGET_SQL,
  RETENTION_LOCATION_CAP_SQL,
  SESSION_COLUMNS,
  UPSERT_LOCATION,
  UPSERT_SESSION,
  changes,
  classify,
  decodeHydratedRow,
  deriveSessionRow,
  str,
  toolsJsonFor,
} from "../../src/persist/worker-core.ts"
import { PERSIST_ERROR_CODES, type PersistErrorCode } from "../../src/shared/error-codes.ts"
import type { PersistFlushRow } from "../../src/persist/protocol.ts"
import { RAW_SECRET, fixtureAnalysisFor } from "../support/fixtures.ts"
import { runProperty } from "../support/random.ts"

// ---------------------------------------------------------------------------
// Schema invariants (checked statically; SQLite would only fail at runtime)
// ---------------------------------------------------------------------------

type Column = (typeof SESSION_COLUMNS)[number]
const COLUMNS = SESSION_COLUMNS as readonly string[]

/** Column names of a `CREATE TABLE` body in the DDL. */
function ddlColumns(table: string): string[] {
  const body = DDL.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`))?.[1]
  assert.ok(body, `DDL must define the ${table} table on multiple lines`)
  return body!
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0 && !/^PRIMARY KEY/.test(line))
    .map(line => line.split(/\s+/)[0]!)
}

/** Every `excluded.X` / `session.X` column a statement references. */
function qualifiedColumns(sql: string): string[] {
  return [...sql.matchAll(/\b(?:excluded|session)\.([a-z_]+)/g)].map(match => match[1]!)
}

/** Tables a statement reads from, joins, or writes to (`DO UPDATE SET` is not a table reference). */
function referencedTables(sql: string): string[] {
  return [...sql.replace(/'[^']*'/g, "''").matchAll(/\b(FROM|JOIN|INTO|(?<!DO )UPDATE)\s+([a-z_]+)/gi)].map(match => match[2]!)
}

/** Bare column names in the select list of a `SELECT … FROM session` statement. */
function selectedColumns(sql: string): string[] {
  const list = sql.slice("SELECT".length, sql.search(/\bFROM\b/)).replace(/\bAS\s+[A-Za-z_]+/g, "")
  const functions = new Set(["COUNT", "DISTINCT", "IFNULL", "SUM", "MAX"])
  return [...new Set([...list.matchAll(/\b([a-z_][a-z_0-9]*)\b/g)].map(match => match[1]!).filter(name => !functions.has(name.toUpperCase())))]
}

test("the session upsert binds exactly one placeholder per column, in column order", () => {
  const insertColumns = UPSERT_SESSION.match(/INSERT INTO session \(([^)]*)\)/)![1]!.split(",").map(name => name.trim())
  assert.deepEqual(insertColumns, [...SESSION_COLUMNS])
  const placeholders = UPSERT_SESSION.match(/VALUES \(([^)]*)\)/)![1]!.split(",").map(name => name.trim())
  assert.deepEqual(placeholders, SESSION_COLUMNS.map(() => "?"), "a mismatch here binds values to the wrong columns or fails at runtime")
})

test("every column the statements reference exists (a typo would only surface as a generic failure code)", () => {
  for (const column of qualifiedColumns(UPSERT_SESSION)) assert.ok(COLUMNS.includes(column), `UPSERT_SESSION references unknown session column "${column}"`)
  for (const [name, sql] of [
    ["HYDRATE_SQL", HYDRATE_SQL],
    ["HEALTH_TOTALS_SQL", HEALTH_TOTALS_SQL],
    ["GLOBAL_STATS_SESSION_SQL", GLOBAL_STATS_SESSION_SQL],
  ] as const) {
    assert.match(sql, /\bFROM session\b/)
    for (const column of selectedColumns(sql)) assert.ok(COLUMNS.includes(column), `${name} selects unknown session column "${column}"`)
  }
  assert.deepEqual(selectedColumns(HYDRATE_SQL).sort(), ["last_active_at", "payload", "session_id"])
  // The aggregate is computed from indexed columns; it must never read the
  // compressed payload or the bookkeeping columns.
  const selected = selectedColumns(GLOBAL_STATS_SESSION_SQL)
  for (const column of ["payload", "payload_bytes", "raw_bytes", "updated_at", "hook_error_count", "last_error_code", "last_error_at"]) {
    assert.ok(!selected.includes(column), `the aggregate query must not read ${column}`)
  }
  for (const column of ["session_id", "location_key", "snapshot_count", "latest_estimated_input_tokens", "peak_estimated_input_tokens", "usage_input", "usage_captured_at", "tools_json"]) {
    assert.ok(selected.includes(column), `the aggregate query needs ${column}`)
  }
})

test("the column list and the DDL describe the same tables (no drift)", () => {
  assert.deepEqual([...SESSION_COLUMNS].sort(), ddlColumns("session").sort())
  assert.deepEqual(ddlColumns("location").sort(), ["directory", "key", "last_seen_at", "workspace_id"])
})

test("the conflict target is the primary key, and the upsert is guarded against stale writers", () => {
  assert.match(DDL, /PRIMARY KEY \(location_key, session_id\)/)
  assert.match(UPSERT_SESSION, /ON CONFLICT \(location_key, session_id\) DO UPDATE SET/)
  assert.match(UPSERT_SESSION, /WHERE excluded\.updated_at >= session\.updated_at/, "a stale flush from an old instance must lose against newer rows")
  // Replace-not-sum across restarts: usage columns only move forward in time.
  assert.match(UPSERT_SESSION, /excluded\.usage_captured_at IS NOT NULL AND \(session\.usage_captured_at IS NULL OR excluded\.usage_captured_at >= session\.usage_captured_at\)/)
  const guarded = [...UPSERT_SESSION.matchAll(/(usage_\w+) = CASE WHEN/g)].map(match => match[1]!)
  assert.deepEqual(guarded.sort(), ["usage_cache_read", "usage_cache_write", "usage_captured_at", "usage_input", "usage_output", "usage_reasoning"], "every usage column sits behind the guard")
  const unguarded = [...UPSERT_SESSION.matchAll(/\n  (usage_\w+) = excluded\./g)].map(match => match[1]!)
  assert.deepEqual(unguarded, [], "no usage column may be assigned unconditionally")
})

test("every statement touches only this plugin's own tables", () => {
  // The plugin never opens OpenCode's database; retention deletes are scoped
  // to the rows of this schema exclusively.
  const own = new Set(["session", "location", "meta"])
  assert.deepEqual([...DDL.matchAll(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/g)].map(match => match[1]!).sort(), ["location", "meta", "session"], "the schema creates exactly its three tables")
  for (const [name, sql] of Object.entries({ UPSERT_SESSION, UPSERT_LOCATION, HYDRATE_SQL, HEALTH_TOTALS_SQL, GLOBAL_STATS_SESSION_SQL, GLOBAL_STATS_LOCATION_SQL, LOCATION_DIRECTORIES_SQL, RETENTION_LOCATION_CAP_SQL, RETENTION_BYTE_BUDGET_SQL, READ_META_SQL, WRITE_META_SQL })) {
    for (const table of referencedTables(sql)) assert.ok(own.has(table), `${name} references table "${table}", which is not this plugin's`)
  }
  assert.deepEqual(referencedTables(GLOBAL_STATS_LOCATION_SQL).sort(), ["location", "session"])
  // Retention addresses rows by rowid, never by a bare session id.
  for (const sql of [RETENTION_LOCATION_CAP_SQL, RETENTION_BYTE_BUDGET_SQL]) assert.match(sql, /^DELETE FROM session WHERE rowid IN \(\s*SELECT rowid FROM session /)
})

test("the indexes the queries rely on are declared on the columns they filter or sort by", () => {
  assert.match(DDL, /CREATE INDEX IF NOT EXISTS session_active_idx ON session \(last_active_at\)/)
  assert.match(DDL, /CREATE INDEX IF NOT EXISTS session_model_idx ON session \(model_provider, model_id\)/)
  assert.match(HYDRATE_SQL, /WHERE location_key = \? ORDER BY last_active_at DESC, session_id LIMIT \?/, "hydration is bounded per location, newest first")
  assert.match(GLOBAL_STATS_LOCATION_SQL, /ORDER BY lastActiveAt DESC LIMIT 50/, "the location table is bounded")
})

// ---------------------------------------------------------------------------
// classify: driver error -> fixed code (privacy-critical)
// ---------------------------------------------------------------------------

test("classify maps locked databases, corruption, and filesystem failures to their fixed codes", () => {
  const cases: [unknown, PersistErrorCode][] = [
    [new Error("SQLITE_BUSY: database is locked"), "busy-timeout"],
    [new Error("insert fail: database is locked"), "busy-timeout"],
    [new Error("file is not a database"), "db-corrupt"],
    [new Error("database disk image is malformed"), "db-corrupt"],
    [new Error("EACCES: permission denied, open '/state/context-doctor.db'"), "db-open-failed"],
    [new Error("EPERM: operation not permitted"), "db-open-failed"],
    [new Error("EROFS: read-only file system"), "db-open-failed"],
    [new Error("ENOSPC: no space left on device"), "db-open-failed"],
    [new Error("EISDIR: illegal operation on a directory"), "db-open-failed"],
    [new Error("ENOTDIR: not a directory"), "db-open-failed"],
  ]
  for (const [error, expected] of cases) assert.equal(classify(error, "flush-failed"), expected)
})

test("classify recognizes every message Bun's sqlite reports for a damaged database", () => {
  // Measured against bun:sqlite 1.4.2 by damaging a real database eight ways
  // (garbage, zeroed header, zeroed body, scrambled interior pages, smashed
  // page-1 b-tree, corrupted page-size field, truncated to half, header only).
  // The driver reports exactly two messages, and the SQLITE_<CODE> token is on
  // `error.code`, never in the message - so classification is by this prose.
  for (const message of ["file is not a database", "database disk image is malformed"]) {
    assert.equal(classify(new Error(message), "init-failed"), "db-corrupt", message)
  }
})

test("classify falls back to the caller's code for anything it does not recognize", () => {
  for (const fallback of ["flush-failed", "hydrate-failed", "init-failed", "query-failed"] as const) {
    assert.equal(classify(new Error("something else went wrong in a driver"), fallback), fallback)
    assert.equal(classify(new Error(""), fallback), fallback)
    assert.equal(classify(new TypeError("x is not a function"), fallback), fallback)
    assert.equal(classify(new RangeError("offset is out of bounds"), fallback), fallback)
  }
})

test("classify tolerates non-Error values without throwing", () => {
  assert.equal(classify("SQLITE_BUSY", "init-failed"), "busy-timeout", "a thrown string is classified by its text")
  assert.equal(classify(null, "query-failed"), "query-failed")
  assert.equal(classify(undefined, "query-failed"), "query-failed")
  assert.equal(classify({ code: "SQLITE_BUSY" }, "query-failed"), "query-failed", "a plain object carries no message text")
  assert.equal(classify(42, "query-failed"), "query-failed")
})

test("classify precedence is locked > corrupt > filesystem when a message matches several", () => {
  assert.equal(classify(new Error("SQLITE_BUSY after EACCES and malformed"), "init-failed"), "busy-timeout")
  assert.equal(classify(new Error("malformed and EACCES"), "init-failed"), "db-corrupt")
  // A SQLITE_<CODE> token on its own is NOT recognized (only the prose is);
  // it falls to the caller's code rather than being guessed.
  assert.equal(classify(new Error("SQLITE_CORRUPT"), "init-failed"), "init-failed")
})

test("classify NEVER returns free-form text: the result is always a fixed code (property)", () => {
  // The privacy guarantee of the persistence layer, as a property over
  // arbitrary inputs: whatever the driver throws, only a vocabulary member
  // leaves the layer. Raw messages, paths, and stack fragments never do.
  const vocabulary = PERSIST_ERROR_CODES as readonly string[]
  const fragments = ["SQLITE_BUSY", "database is locked", "not a database", "malformed", "corrupt", "EACCES", "EPERM", "EROFS", "ENOSPC", "EISDIR", "not a directory", "/Users/x/secret.db", RAW_SECRET, "SELECT * FROM", ""]
  runProperty(3_000, random => {
    const message = Array.from({ length: random.int(0, 6) }, () => random.pick(fragments)).join(random.pick([" ", ": ", "", "\n"]))
    const input = random.pick([new Error(message), new TypeError(message), message, null, undefined, { message }, random.int(0, 99)])
    const fallback = random.pick(["flush-failed", "hydrate-failed", "init-failed", "query-failed"] as const)
    const code = classify(input, fallback)
    assert.equal(typeof code, "string")
    assert.ok(vocabulary.includes(code), `classify returned "${code}", which is not a fixed code`)
  })
})

test("the fixed vocabularies are closed, unique, and disjoint", () => {
  assert.equal(new Set(PERSIST_ERROR_CODES).size, PERSIST_ERROR_CODES.length)
  assert.ok(PERSIST_ERROR_CODES.every(code => /^[a-z-]+$/.test(code)), "codes are kebab-case identifiers, never sentences")
})

// ---------------------------------------------------------------------------
// small guards
// ---------------------------------------------------------------------------

test("changes() reads a driver's change count and is 0 for anything else", () => {
  assert.equal(changes({ changes: 5 }), 5)
  assert.equal(changes({ changes: 2.5 }), 2.5, "non-integer counts pass through; they are only summed and compared")
  assert.equal(changes({ changes: 0 }), 0)
  assert.equal(changes({ changes: Number.NaN }), 0)
  assert.equal(changes({ changes: "3" }), 0)
  assert.equal(changes({}), 0)
  for (const value of [null, undefined, 5, "x", [], () => {}]) assert.equal(changes(value), 0)
})

test("str() passes strings through and yields the fallback for everything else", () => {
  assert.equal(str("abc"), "abc")
  assert.equal(str(""), "", "an empty string is a string")
  assert.equal(str(123, "fallback"), "fallback")
  assert.equal(str(null, "fallback"), "fallback")
  assert.equal(str(undefined), "")
  assert.equal(str({ toString: () => "no" }, "fallback"), "fallback", "objects are never stringified")
})

// ---------------------------------------------------------------------------
// toolsJsonFor: the compact per-session tool ranking stored for the aggregate
// ---------------------------------------------------------------------------

const snapshotWith = (tools: unknown) => ({ tools })

test("toolsJsonFor stores the LATEST snapshot's ranked tools as a compact JSON pair", () => {
  const older = snapshotWith({ ranked: [{ id: "stale", estimatedTokens: 999 }], io: { ranked: [{ name: "stale", calls: 9, results: 9, estimatedTokens: 9 }] } })
  const latest = snapshotWith({
    ranked: [{ id: "read", estimatedTokens: 30 }, { id: "bash", estimatedTokens: 36 }],
    io: { ranked: [{ name: "read", calls: 1, results: 1, estimatedTokens: 21 }] },
  })
  assert.deepEqual(JSON.parse(toolsJsonFor([older, latest])!), { s: [["read", 30], ["bash", 36]], io: [["read", 1, 1, 21]] })
})

test("toolsJsonFor yields null when there is no usable tools object", () => {
  for (const snapshots of [[], [{}], [5, "text", null], [{ tools: null }], [{ tools: "not an object" }]]) {
    assert.equal(toolsJsonFor(snapshots), null)
  }
})

test("toolsJsonFor is bounded to MAX_TOOL_ENTRIES and skips malformed entries", () => {
  const ranked = Array.from({ length: MAX_TOOL_ENTRIES + 10 }, (_, index) => ({ id: `tool_${index}`, estimatedTokens: index }))
  const parsed = JSON.parse(toolsJsonFor([snapshotWith({ ranked })])!) as { s: unknown[][]; io: unknown[] }
  assert.equal(parsed.s.length, MAX_TOOL_ENTRIES)
  assert.deepEqual(parsed.s.at(-1), [`tool_${MAX_TOOL_ENTRIES - 1}`, MAX_TOOL_ENTRIES - 1])
  assert.deepEqual(parsed.io, [], "no I/O ranking yields an empty list")

  const messy = snapshotWith({
    ranked: [null, 5, "x", {}, { id: 7, estimatedTokens: 1 }, { id: "ok", estimatedTokens: "not-a-number" }, { estimatedTokens: 5 }],
    io: { ranked: [null, {}, { name: "ok" }, { name: "bash", calls: "1", results: 2, estimatedTokens: 3 }] },
  })
  assert.deepEqual(JSON.parse(toolsJsonFor([messy])!), { s: [["ok", 0]], io: [["ok", 0, 0, 0], ["bash", 0, 2, 3]] }, "a string id/name is all an entry needs: missing numbers become 0, entries without one are dropped")
})

// ---------------------------------------------------------------------------
// deriveSessionRow: flush row -> columns + gzip'd payload
// ---------------------------------------------------------------------------

function column(row: { values: unknown[] }, name: Column): unknown {
  return row.values[SESSION_COLUMNS.indexOf(name)]
}

const SNAPSHOTS = [fixtureAnalysisFor("ses_row", 1_000, 100), fixtureAnalysisFor("ses_row", 2_000, 300), fixtureAnalysisFor("ses_row", 3_000, 200)]

function flushRow(overrides: Partial<PersistFlushRow> = {}): PersistFlushRow {
  return {
    sessionID: "ses_row",
    lastActiveAt: 5_000,
    record: { snapshots: SNAPSHOTS, errors: { count: 2, lastAt: 4_000, lastCode: "analysis-failed" } },
    ...overrides,
  }
}

const USAGE_COLUMNS = ["usage_input", "usage_output", "usage_reasoning", "usage_cache_read", "usage_cache_write", "usage_captured_at"] as const

test("deriveSessionRow emits exactly one value per column, keyed by the given location", () => {
  const row = deriveSessionRow(flushRow(), "/work/project", 9_000)
  assert.equal(row.values.length, SESSION_COLUMNS.length, "one value per column - see the placeholder-count test")
  assert.equal(column(row, "location_key"), "/work/project")
  assert.equal(column(row, "session_id"), "ses_row")
  assert.equal(column(deriveSessionRow(flushRow(), "/elsewhere#ws", 0), "location_key"), "/elsewhere#ws", "the location key is a parameter, never hidden state")
})

test("deriveSessionRow summarizes the newest snapshot and the whole history", () => {
  const row = deriveSessionRow(flushRow(), "/work/project", 9_000)
  const latest = SNAPSHOTS[2]!
  assert.equal(column(row, "agent"), "build")
  assert.equal(column(row, "model_provider"), "anthropic")
  assert.equal(column(row, "model_id"), "claude-sonnet-4-5")
  assert.equal(column(row, "model_variant"), "high")
  assert.equal(column(row, "first_captured_at"), 1_000)
  assert.equal(column(row, "last_captured_at"), 3_000)
  assert.equal(column(row, "last_active_at"), 5_000)
  assert.equal(column(row, "snapshot_count"), 3)
  assert.equal(column(row, "hook_error_count"), 2)
  assert.equal(column(row, "last_error_code"), "analysis-failed")
  assert.equal(column(row, "last_error_at"), 4_000)
  assert.equal(column(row, "latest_estimated_input_tokens"), 200, "the LATEST context, never the sum (600)")
  assert.equal(column(row, "latest_system_tokens"), latest.totals.systemTokens)
  assert.equal(column(row, "latest_message_tokens"), latest.totals.messageTokens)
  assert.equal(column(row, "latest_tool_tokens"), latest.totals.toolTokens)
  assert.equal(column(row, "latest_message_count"), latest.messages.total)
  assert.equal(column(row, "peak_estimated_input_tokens"), 300, "the peak across the retained history")
  assert.equal(column(row, "tools_json"), toolsJsonFor(SNAPSHOTS))
})

test("a missing model variant is stored as NULL, not as the string \"undefined\"", () => {
  const noVariant = { ...SNAPSHOTS[0]!, model: { providerID: "p", id: "m" } }
  const row = deriveSessionRow(flushRow({ record: { snapshots: [noVariant], errors: { count: 0 } } }), "/k", 0)
  assert.equal(column(row, "model_variant"), null)
  assert.equal(column(row, "model_provider"), "p")
})

test("deriveSessionRow: the payload gunzips to the exact history, and the byte counts match", () => {
  const input = flushRow()
  const row = deriveSessionRow(input, "/work/project", 9_000)
  const payload = column(row, "payload") as Uint8Array
  assert.ok(payload instanceof Uint8Array)
  const raw = gunzipSync(Buffer.from(payload)).toString("utf8")
  assert.deepEqual(JSON.parse(raw), { v: 1, snapshots: input.record.snapshots, errors: input.record.errors })
  assert.equal(column(row, "payload_bytes"), payload.byteLength)
  assert.equal(column(row, "raw_bytes"), Buffer.byteLength(raw, "utf8"))
  assert.equal(row.rawBytes, Buffer.byteLength(raw, "utf8"))
  assert.equal(row.compressedBytes, payload.byteLength)
  assert.ok(payload.byteLength < Buffer.byteLength(raw, "utf8"), "the payload is actually compressed")
})

test("deriveSessionRow is deterministic and never stores raw content", () => {
  const a = deriveSessionRow(flushRow(), "/work/project", 9_000)
  const b = deriveSessionRow(flushRow(), "/work/project", 123_456)
  assert.deepEqual(a.values, b.values, "same input -> byte-identical row (including the gzip'd payload), independent of the write clock")
  const onDisk = [...a.values.filter(value => !(value instanceof Uint8Array)).map(value => JSON.stringify(value)), gunzipSync(Buffer.from(column(a, "payload") as Uint8Array)).toString("utf8")].join("\n")
  assert.ok(!onDisk.includes(RAW_SECRET), "neither the indexed columns nor the payload carry raw content")
  assert.ok(!onDisk.includes("Read a file from the local filesystem."), "tool description text stays out too")
})

test("usage columns are NULL without usage and populated with it", () => {
  const without = deriveSessionRow(flushRow(), "/k", 0)
  assert.deepEqual(USAGE_COLUMNS.map(name => column(without, name)), [null, null, null, null, null, null])
  const usage = { input: 4_000, output: 10, reasoning: 1, cacheRead: 500, cacheWrite: 40, capturedAt: 6_000 }
  const withUsage = deriveSessionRow(flushRow({ usage }), "/k", 0)
  assert.deepEqual(USAGE_COLUMNS.map(name => column(withUsage, name)), [4_000, 10, 1, 500, 40, 6_000])
})

test("updated_at is the latest activity across snapshots, errors, and usage (the stale-writer guard)", () => {
  const updatedAt = (overrides: Partial<PersistFlushRow>) => column(deriveSessionRow(flushRow(overrides), "/k", 9_000), "updated_at")
  const usage = (capturedAt: number) => ({ input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, capturedAt })
  assert.equal(updatedAt({}), 5_000, "the session's last activity")
  assert.equal(updatedAt({ lastActiveAt: 100 }), 4_000, "a later error outranks an older activity stamp")
  assert.equal(updatedAt({ lastActiveAt: 100, record: { snapshots: [fixtureAnalysisFor("s", 7_777, 1)], errors: { count: 0 } } }), 7_777, "a later capture outranks both")
  assert.equal(updatedAt({ lastActiveAt: 100, usage: usage(8_888) }), 8_888, "a later usage event outranks all")
  assert.equal(updatedAt({ lastActiveAt: 9_999, usage: usage(1), record: { snapshots: [], errors: { count: 1, lastAt: 2 } } }), 9_999)
})

test("deriveSessionRow degrades on a malformed row instead of throwing", () => {
  const row = deriveSessionRow(
    { sessionID: "ses_bad", lastActiveAt: "not-a-number" as never, record: { snapshots: null as never, errors: undefined as never } },
    "/k",
    9_000,
  )
  assert.equal(row.values.length, SESSION_COLUMNS.length)
  assert.equal(column(row, "snapshot_count"), 0)
  assert.equal(column(row, "hook_error_count"), 0)
  assert.equal(column(row, "last_error_code"), null)
  assert.equal(column(row, "last_error_at"), null)
  assert.equal(column(row, "last_active_at"), 9_000, "a missing activity stamp falls back to the write time")
  assert.equal(column(row, "agent"), "")
  assert.equal(column(row, "first_captured_at"), 0)
  assert.equal(column(row, "peak_estimated_input_tokens"), 0)
  assert.equal(column(row, "tools_json"), null)
})

// ---------------------------------------------------------------------------
// decodeHydratedRow: stored row -> hydrated session
// ---------------------------------------------------------------------------

/** A stored payload exactly as the worker writes it; with no `errors` the key is absent. */
function storedPayload(snapshots: unknown, errors?: unknown): Buffer {
  return gzipSync(Buffer.from(JSON.stringify({ v: 1, snapshots, ...(errors === undefined ? {} : { errors }) }), "utf8"))
}

/** What SQLite hands back for `SELECT session_id, last_active_at, payload`. */
function storedRow(payload: unknown, fields: { session_id?: unknown; last_active_at?: unknown } = {}): unknown {
  return { session_id: "ses_disk", last_active_at: 4242, ...fields, payload }
}

test("decodeHydratedRow restores the session id, activity, snapshots, and error record", () => {
  const snapshots = [fixtureAnalysisFor("ses_disk", 1, 10), fixtureAnalysisFor("ses_disk", 2, 20)]
  assert.deepEqual(decodeHydratedRow(storedRow(storedPayload(snapshots, { count: 1, lastAt: 5, lastCode: "analysis-failed" }))), {
    sessionID: "ses_disk",
    lastActiveAt: 4242,
    snapshots,
    errors: { count: 1, lastAt: 5, lastCode: "analysis-failed" },
  })
})

test("decodeHydratedRow accepts a Buffer, a Uint8Array, or a raw ArrayBuffer payload", () => {
  const payload = storedPayload([])
  const shapes: [string, unknown][] = [
    ["Buffer", Buffer.from(payload)],
    ["Uint8Array", new Uint8Array(payload)],
    ["ArrayBuffer", payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)],
  ]
  for (const [shape, value] of shapes) assert.equal(decodeHydratedRow(storedRow(value))?.sessionID, "ses_disk", `payload as ${shape}`)
  assert.deepEqual(decodeHydratedRow({ session_id: undefined, payload }), undefined, "an undefined session id does not become a default")
})

test("deriveSessionRow and decodeHydratedRow round-trip each other", () => {
  const input = flushRow()
  const row = deriveSessionRow(input, "/work/project", 9_000)
  const decoded = decodeHydratedRow({ session_id: input.sessionID, last_active_at: input.lastActiveAt, payload: column(row, "payload") })
  assert.deepEqual(decoded, {
    sessionID: input.sessionID,
    lastActiveAt: input.lastActiveAt,
    snapshots: [...input.record.snapshots],
    errors: input.record.errors,
  })
})

test("decodeHydratedRow returns undefined for every row that must be skipped, and never throws", () => {
  const good = storedPayload([])
  const skipped: [string, unknown][] = [
    ["null row", null],
    ["undefined row", undefined],
    ["a primitive row", 5],
    ["no session id", storedRow(good, { session_id: undefined })],
    ["empty session id", storedRow(good, { session_id: "" })],
    ["non-string session id", storedRow(good, { session_id: 123 })],
    ["missing payload", { session_id: "ses_x" }],
    ["payload is not gzip", storedRow(Buffer.from("plain text that is not gzip at all"))],
    ["payload is truncated gzip", storedRow(good.subarray(0, Math.floor(good.length / 2)))],
    ["gzip of non-JSON", storedRow(storedPayload("not-an-array"))],
    ["gzip of a JSON non-object", storedRow(gzipSync(Buffer.from("[1,2,3]", "utf8")))],
    ["snapshots missing", storedRow(storedPayload(undefined))],
  ]
  for (const [label, value] of skipped) assert.equal(decodeHydratedRow(value), undefined, label)
  assert.ok(decodeHydratedRow(storedRow(good)), "sanity: the same row with a valid payload decodes")
})

test("decodeHydratedRow coerces the error record and activity stamp defensively", () => {
  assert.deepEqual(decodeHydratedRow(storedRow(storedPayload([], undefined)))?.errors, { count: 0 }, "no error record -> a zero count and no optional fields")
  assert.deepEqual(decodeHydratedRow(storedRow(storedPayload([], { count: "3", lastAt: "yesterday", lastCode: 7 })))?.errors, { count: 0 }, "ill-typed optional fields are dropped, never coerced")
  assert.deepEqual(decodeHydratedRow(storedRow(storedPayload([], { count: 4, lastAt: 9, lastCode: "busy-timeout" })))?.errors, { count: 4, lastAt: 9, lastCode: "busy-timeout" })
  assert.equal(decodeHydratedRow({ session_id: "ses_x", payload: storedPayload([]) })?.lastActiveAt, 0)
})

test("worker-core stays worker-free: it imports only zlib from the platform", () => {
  // The architecture suite enforces this tree-wide; it is restated because it
  // is precisely what makes this file testable in-process.
  const source = readFileSync(new URL("../../src/persist/worker-core.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
  const imports = (pattern: RegExp) => [...source.matchAll(pattern)].map(match => match[1]!)
  assert.deepEqual(imports(/from\s+"(node:[^"]+)"/g), ["node:zlib"], "static builtin imports")
  assert.deepEqual(imports(/\bimport\(\s*"([^"]+)"/g), [], "no dynamic imports (that is how the shell loads a sqlite engine)")
  assert.deepEqual(imports(/from\s+"(bun:[^"]+)"/g), [])
  assert.ok(!source.includes("parentPort"), "no worker-thread port")
  // "bun:sqlite" / "node:sqlite" may appear only as the engine-name literals of the Engine type.
  assert.deepEqual([...source.matchAll(/"(bun:sqlite|node:sqlite)"/g)].map(match => match[0]), ['"bun:sqlite"', '"node:sqlite"'])
  assert.match(source, /type Engine = "bun:sqlite" \| "node:sqlite"/)
})
