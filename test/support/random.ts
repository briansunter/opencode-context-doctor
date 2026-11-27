/**
 * Deterministic pseudo-random source for property-style tests.
 *
 * mulberry32 is tiny, fast, and fully determined by its seed, so a failing
 * property prints the seed and replays exactly - no flaky "random" failures.
 */

export interface Random {
  /** Uniform float in [0, 1). */
  next(): number
  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number
  pick<T>(items: readonly T[]): T
  boolean(): boolean
  /** A string of `length` chars drawn from `alphabet`. */
  string(length: number, alphabet?: string): string
}

const DEFAULT_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./ "

export function createRandom(seed: number): Random {
  if (!Number.isInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer, got ${seed}`)
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: items => {
      if (items.length === 0) throw new Error("cannot pick from an empty array")
      return items[Math.min(items.length - 1, Math.floor(next() * items.length))]!
    },
    boolean: () => next() < 0.5,
    string: (length, alphabet = DEFAULT_ALPHABET) => {
      let out = ""
      for (let i = 0; i < length; i += 1) out += alphabet[Math.min(alphabet.length - 1, Math.floor(next() * alphabet.length))]
      return out
    },
  }
}

/** Default seed shared by every property test: stable across runs and machines. */
export const PROPERTY_SEED = 0xc0ffee

/**
 * Runs `body` for `cases` seeded cases. A failure reports the case index and
 * the seed, so it replays exactly - never a flaky "random" failure.
 */
export function runProperty(cases: number, body: (random: Random, index: number) => void, seed: number = PROPERTY_SEED): void {
  const random = createRandom(seed)
  for (let index = 0; index < cases; index += 1) {
    try {
      body(random, index)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`property failed on case ${index} of ${cases} (seed 0x${seed.toString(16)}): ${message}`, { cause: error })
    }
  }
}
