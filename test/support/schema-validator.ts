/**
 * Test-only validator for the JSON-Schema subset used by the RPC contract
 * (src/rpc.ts): type, properties, required, additionalProperties, items, enum,
 * minLength, minimum, maximum.
 *
 * The RPC contract is the wire boundary between the server plugin and the TUI,
 * and its TypeScript types (src/types.ts) are hand-kept in lockstep with the
 * schemas. Validating payloads - fixtures AND real ones produced by the plugin
 * and the persistence worker - is what actually enforces that lockstep.
 */

export interface SchemaLike {
  type?: string
  properties?: Record<string, SchemaLike>
  required?: readonly string[]
  additionalProperties?: boolean
  items?: SchemaLike | boolean
  enum?: readonly unknown[]
  minLength?: number
  minimum?: number
  maximum?: number
}

export function validate(schema: SchemaLike | boolean | undefined, value: unknown, path = "$"): string[] {
  if (schema === undefined || schema === true) return []
  const errors: string[] = []
  if (schema === false) return [`${path}: schema forbids any value`]
  const s = schema
  if (s.type !== undefined) {
    const ok =
      (s.type === "object" && typeof value === "object" && value !== null && !Array.isArray(value)) ||
      (s.type === "array" && Array.isArray(value)) ||
      (s.type === "string" && typeof value === "string") ||
      (s.type === "number" && typeof value === "number") ||
      (s.type === "integer" && typeof value === "number" && Number.isInteger(value)) ||
      (s.type === "boolean" && typeof value === "boolean")
    if (!ok) return [`${path}: expected ${s.type}, got ${Array.isArray(value) ? "array" : typeof value}`]
  }
  if (s.enum !== undefined && !s.enum.some(option => option === value)) {
    errors.push(`${path}: ${JSON.stringify(value)} not in enum ${JSON.stringify(s.enum)}`)
  }
  if (typeof value === "string" && s.minLength !== undefined && value.length < s.minLength) {
    errors.push(`${path}: shorter than minLength ${s.minLength}`)
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    if (s.minimum !== undefined && value < s.minimum) errors.push(`${path}: below minimum ${s.minimum}`)
    if (s.maximum !== undefined && value > s.maximum) errors.push(`${path}: above maximum ${s.maximum}`)
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    for (const key of s.required ?? []) {
      if (!(key in record)) errors.push(`${path}.${key}: required but missing`)
    }
    if (s.properties) {
      for (const [key, child] of Object.entries(s.properties)) {
        if (key in record) errors.push(...validate(child, record[key], `${path}.${key}`))
      }
      if (s.additionalProperties === false) {
        for (const key of Object.keys(record)) {
          if (!(key in s.properties)) errors.push(`${path}.${key}: additional property not allowed`)
        }
      }
    }
  }
  if (Array.isArray(value) && s.items && typeof s.items === "object") {
    value.forEach((item, index) => {
      errors.push(...validate(s.items as SchemaLike, item, `${path}[${index}]`))
    })
  }
  return errors
}

/** Assert-style helper: returns the validation errors, or throws with all of them listed. */
export function expectValid(label: string, schema: SchemaLike | boolean | undefined, value: unknown): void {
  const errors = validate(schema, value)
  if (errors.length > 0) throw new Error(`${label} violates the RPC schema:\n  ${errors.join("\n  ")}`)
}
