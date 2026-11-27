/**
 * Minimal ambient types for the Bun APIs used by the test support code.
 *
 * This repository typechecks against @types/node only (no @types/bun, by
 * design - see src/shared/bun-sqlite.d.ts for the same approach). The
 * architecture tests need two Bun-specific APIs because they must replicate
 * what the Bun-based OpenCode host does at load time: its module resolution
 * (`Bun.resolveSync`, which infers `.ts`/`.tsx` extensions) and its import
 * scanning (`Bun.Transpiler.scan`). These declarations cover only that surface.
 */
declare namespace Bun {
  interface TranspilerOptions {
    loader?: "ts" | "tsx" | "js" | "jsx"
  }

  interface Transpiler {
    scan(code: string): { imports: { path: string; kind: string }[] }
  }

  var Transpiler: {
    new (options?: TranspilerOptions): Transpiler
  }

  /** Resolves `specifier` from `rootDir` with Bun's rules (extension inference included). Throws when unresolvable. */
  function resolveSync(specifier: string, rootDir?: string): string
}
