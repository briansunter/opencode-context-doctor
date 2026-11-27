/**
 * Deterministic persistence-manager test backend: a fully controllable fake of
 * the worker-thread transport. Requests are recorded, never answered unless a
 * test says so - which is what makes blocking writers, bounded queues, and
 * coalescing observable without timers or real threads.
 *
 * Real worker + SQLite roundtrips live in test/persist/worker.test.ts.
 */
import type { PersistErrorCode } from "../../src/shared/error-codes.ts"
import type { PersistenceBackend } from "../../src/persist/manager.ts"
import type { PersistRequest, PersistResponse } from "../../src/persist/protocol.ts"

export class FakeBackend implements PersistenceBackend {
  readonly posted: PersistRequest[] = []
  private listener: ((response: PersistResponse) => void) | undefined
  terminated = false

  post(message: PersistRequest): void {
    this.posted.push(message)
  }

  onMessage(listener: (response: PersistResponse) => void): void {
    this.listener = listener
  }

  async terminate(): Promise<void> {
    this.terminated = true
  }

  requestsOf<K extends PersistRequest["kind"]>(kind: K): Extract<PersistRequest, { kind: K }>[] {
    return this.posted.filter(request => request.kind === kind) as Extract<PersistRequest, { kind: K }>[]
  }

  respond(request: PersistRequest, result: unknown): void {
    this.listener?.({ id: request.id, ok: true, kind: request.kind, result } as PersistResponse)
  }

  fail(request: PersistRequest, code: PersistErrorCode): void {
    this.listener?.({ id: request.id, ok: false, code })
  }

  /** Respond to the init request so the manager becomes active. */
  async untilActive(): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const init = this.requestsOf("init")[0]
      if (init !== undefined) {
        this.respond(init, { dbPath: "/tmp/fake.db", engine: "bun:sqlite", recoveredFromCorruption: false, schemaVersion: 1 })
        await new Promise(resolve => setTimeout(resolve, 5))
        return
      }
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    throw new Error("init was never posted")
  }

  async untilPosted<K extends PersistRequest["kind"]>(kind: K): Promise<Extract<PersistRequest, { kind: K }>> {
    // Only requests posted AFTER this call count (a late-arriving responder
    // must never observe a stale, already-answered request).
    const baseline = this.posted.length
    for (let i = 0; i < 200; i += 1) {
      const request = this.posted.slice(baseline).find(pending => pending.kind === kind)
      if (request !== undefined) return request as Extract<PersistRequest, { kind: K }>
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    throw new Error(`${kind} was never posted`)
  }
}
