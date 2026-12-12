# Architecture

How `opencode-context-doctor` is put together, and the rules that keep it that
way. Every rule marked **enforced** is a test under `test/architecture/`, so it
fails CI when broken rather than quietly eroding.

## The shape of the repository

```
index.ts  tui.tsx  rpc.ts     package entry points - pure re-export shims
src/                         all implementation; the only code that ships
  analytics/                 context-event analysis and token estimation (pure)
  session/                   reported-usage accounting, report assembly, the bounded store
  persist/                   SQLite behind a worker thread
  server/                    host-free building blocks the server entry wires together
  dashboard/                 presentation: view models, table engine, JSX, command flow
  shared/                    error vocabularies, numeric guards, ambient types
  index.ts  tui.tsx  rpc.ts  types.ts     the entries' implementations and the wire contract
test/                        mirrors src/; never shipped
  support/                   harness code shared by the suites and the scripts
  architecture/              the rules in this document, as tests
scripts/                     development harnesses: smoke, preview, screenshots, bench, snapshot
docs/screenshots/
```

Production code never imports from `test/` or `scripts/`, `src/` contains no
tests, and nothing under `test/` or `scripts/` is shipped. **enforced**

## Entry points stay at the package root

`index.ts`, `tui.tsx`, and `rpc.ts` are three-line re-exports of the
implementations in `src/`. They could have moved into `src/` with `exports`
pointing at them - and that would have silently broken the documented install.

The OpenCode loader finds a plugin's entries in two ways:

- **OpenCode 2.0.x** (no longer a stated target since v0.3.0, still supported
  by the root files)
  resolves a local-path install as the *file paths* `<dir>/index`, `<dir>/tui`
  and `<dir>/rpc`. Package `exports` is never consulted.
- **OpenCode 2.3+** (the stated target) resolves a directory whose `package.json` declares `name`
  and `exports` by name, through `exports`.

So the three files must exist at the root *and* `exports` must stay correct.
`test/architecture/entry-resolution.test.ts` replays both algorithms against
this repository, requires the roots to be pure shims, and loads each resolved
entry the way the host does. **enforced**

## Layers, and which way the dependencies point

Each row lists what a layer owns and which layers it may import. A dependency
that is not in the third column is not allowed.
| Layer | Owns | May depend on (within `src/`) |
| --- | --- | --- |
| `src/shared/` | closed error vocabularies, numeric guards | nothing |
| `src/analytics/` | turning a context event into content-free estimates | `analytics` (itself) |
| `src/session/` | usage accounting, report assembly, the bounded in-memory store | `shared`, `analytics`, `session`, `types` |
| `src/persist/` | the write queue, the SQLite worker, retention, the cross-location aggregate | `shared`, `session`, `persist`, `types` |
| `src/server/` | options, hook diagnostics, the MCP name cache, event filtering, the report RPC, location | `shared`, `analytics`, `session`, `persist`, `server`, `types` |
| `src/dashboard/` | everything the user sees: layout, tables, view models, JSX, the command flow, key bindings, palette | `dashboard`, and **`types` only** beyond it |
| `src/types.ts` | the wire contract between server and TUI | types from `analytics` and `session` only |
| `src/rpc.ts` | the RPC schemas | `shared` |
| `src/index.ts` | server plugin wiring | `analytics`, `session`, `persist`, `server`, `shared`, `types`, `rpc` - and nothing else |
| `src/tui.tsx` | CLI plugin wiring | `dashboard`, `rpc`, `types` - and nothing else |

The matrix is deliberately tight: it allows exactly the dependencies that
exist. Adding a cross-layer import fails the suite and forces a decision about
where the code belongs. **enforced**

Two edges deserve their own test because they are the easiest to break with a
"convenient" import:

- **The dashboard depends on the wire contract only.** A view model never
  imports a server-side type, so the TUI cannot grow a hidden coupling to the
  server's internals.
- **The entry modules are leaves.** Nothing imports `src/index.ts` or
  `src/tui.tsx`; logic never flows back into the wiring.

## Purity

The same rules that make the code testable without a host also keep the
model-request path cheap:

- Pure modules (`shared`, `analytics`, `session`, `server`, the `.ts` files of
  `dashboard`, and the pure parts of `persist`) import **no** platform
  builtins, no SDK, and no UI runtime.
- Platform access is confined to three files, each with an explicit allowance:
  `persist/manager.ts` (`worker_threads`, `os`, `path`, `url`),
  `persist/worker.ts` (`fs`, `path`, `worker_threads`, `bun:sqlite`,
  `node:sqlite`), and `persist/worker-core.ts` (`zlib`).
- The SDK is imported at runtime only by the three entries; OpenTUI and Solid
  only by the dashboard's three `.tsx` files and `palette.ts`.
- `types.ts` exports types only, and `rpc.ts` depends on nothing but the
  `@opencode/plugin/rpc` builder and the error vocabulary.
- There are no runtime import cycles. **enforced** for all of the above

## Three invariants

### Raw content never leaves the context hook

The hook sees the assembled system prompt, messages, and tool schemas. What it
passes on is **keys, sizes, counts, and estimates** - never text. That holds
for every surface: memory, every RPC payload, the rendered dashboard, the
plain-text report, the worker, and the database. Errors are the same idea: a
driver or accessor failure becomes a member of a closed vocabulary
(`analysis-failed`, `busy-timeout`, `db-corrupt`, ...) because free-form error
text can echo serialized content.

`test/privacy.test.tsx` drives the real plugin with a marked secret in every
text-bearing field and inspects about 45 surfaces, including every stored row
with its gzip'd payload inflated - a compressed column can never fail a
file-byte search, so inflating is the only honest way to check it.

### The model-request path never waits on disk

All SQLite, gzip, and filesystem work happens in a worker thread, because the
Bun runtime's SQLite drivers are synchronous and would block the server's event
loop. On the capture path the plugin only calls `markDirty`, which is O(1) book
keeping. Flushes are debounced and strictly serial, every worker request has a
timeout, and a storage failure degrades to a fixed code while analytics
continue from memory. `scripts/bench-persist.ts` measures the overhead.

### Estimates and reported numbers never blend

Estimates come from local character-ratio heuristics; reported numbers come
from the provider. They are shown side by side, always labeled, and neither
rescales the other. See the README's "What is measured vs estimated".

## How it is verified

| Concern | Suite |
| --- | --- |
| Entry resolution, package integrity, layer boundaries | `test/architecture/` |
| Analysis and estimation | `test/analytics/` |
| Usage accounting, enrichment, report assembly, the store | `test/session/` |
| The write queue: coalescing, retries, timeouts, the boot race | `test/persist/manager.test.ts` (fake backend, mocked timers) |
| The pure row codec, error classification, schema invariants | `test/persist/worker-core.test.ts` |
| Real worker + SQLite: roundtrip, isolation, retention, corruption, on-disk privacy | `test/persist/worker.test.ts` |
| The cross-location aggregate and its no-double-count rules | `test/persist/stats.test.ts` |
| The server building blocks | `test/server/` |
| Layout and table fitting | `test/dashboard/layout.test.ts`, `table.test.ts` (seeded property tests) |
| View model, plain-text report, arguments, commands, palette, command flow | `test/dashboard/*.test.ts` |
| Real rendered frames on an isolated renderer | `test/dashboard/render.test.tsx` |
| The TUI plugin's wiring, including RPC location scoping | `test/dashboard/tui-plugin.test.ts` |
| The server plugin end to end against an SDK-shaped host | `test/plugin.test.ts` |
| What the server really returns, against the RPC schemas | `test/plugin-contract.test.ts` |
| The privacy model as one matrix | `test/privacy.test.tsx` |

The RPC schemas in `rpc.ts` and the TypeScript types in `types.ts` are
hand-kept in lockstep. What proves it is validating what the server really
returns, not fixtures.

Two testing conventions are worth knowing:

- **Property tests are seeded.** A failure reports its case index and seed and
  replays exactly (`test/support/random.ts`).
- **A helper's time budget must sit below the test's.** Bun fails a test at
  5 s by default; a helper that waits just as long loses its own clear error
  message and its late rejection lands on the next test.

## Proving a refactor is behavior-preserving

`scripts/behavior-snapshot.ts` captures a deterministic JSON snapshot of what
the plugin and the dashboard produce for synthetic inputs: the view model at
many widths, the plain-text reports, arguments, key bindings, palette, and the
server's real RPC payloads including a persisted-then-rehydrated session.
Capture two revisions and diff them.

```sh
git worktree add /tmp/base master
bun run snapshot:behavior /tmp/after.json                      # this checkout
bun scripts/behavior-snapshot.ts /tmp/before.json --root /tmp/base
diff /tmp/before.json /tmp/after.json
```

It runs against any checkout, including revisions that predate the `src/`
layout. A non-empty diff is a behavior change; the snapshot asserts its own
non-triviality (persistence really happened, hydration really restored the
session) so it cannot silently degrade into comparing nothing.
