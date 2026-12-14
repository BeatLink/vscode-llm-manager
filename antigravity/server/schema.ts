// The tasks tool's input, from core's one JSON schema, as the zod shape the MCP SDK takes: the
// Claude Code plugin and this server describe the tool from the same text.

import { z } from 'zod'
import type { ZodTypeAny } from 'zod'

type Json = {
  type?: string
  enum?: string[]
  description?: string
  items?: Json
  properties?: Record<string, Json>
  required?: string[]
}

function zod_of(s: Json): ZodTypeAny {
  let t: ZodTypeAny
  if (s.enum !== undefined && s.enum.length > 0) t = z.enum(s.enum as [string, ...string[]])
  else if (s.type === 'string') t = z.string()
  else if (s.type === 'number') t = z.number()
  else if (s.type === 'boolean') t = z.boolean()
  else if (s.type === 'array') t = z.array(zod_of(s.items ?? {}))
  else if (s.type === 'object') t = z.object(zod_shape(s))
  else t = z.unknown()
  return s.description !== undefined ? t.describe(s.description) : t
}

export function zod_shape(schema: object): Record<string, ZodTypeAny> {
  const s = schema as Json
  const required = new Set(s.required ?? [])
  return Object.fromEntries(
    Object.entries(s.properties ?? {}).map(([k, v]) => {
      const t = zod_of(v)
      return [k, required.has(k) ? t : t.optional()]
    }),
  )
}
