import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { CHANNELS } from '@apogee/protocol'
import { JSON_SCHEMA, load } from 'js-yaml'
import { z } from 'zod'

const base = {
  id: z.string().regex(/^[A-Z][A-Z0-9-]{1,39}$/),
  title: z.string().trim().min(1).max(100),
  severity: z.enum(['CRITICAL', 'WARNING']),
}
const channel = z.enum(CHANNELS)
const window = z
  .strictObject({ from_ms: z.int(), to_ms: z.int() })
  .refine((w) => w.to_ms > w.from_ms, 'Window must be increasing')
const ruleSchema = z
  .discriminatedUnion('type', [
    z.strictObject({
      ...base,
      type: z.literal('rise_time'),
      channel,
      window,
      target_value: z.number(),
      max_duration_ms: z.number().positive(),
    }),
    z.strictObject({
      ...base,
      type: z.literal('steady_state_band'),
      channel,
      window,
      min: z.number(),
      max: z.number(),
      max_violation_ms: z.number().nonnegative(),
      before_meco_ms: z.number().nonnegative().default(0),
    }),
    z.strictObject({
      ...base,
      type: z.literal('max_threshold'),
      channel,
      limit: z.number().positive(),
    }),
    z.strictObject({
      ...base,
      type: z.literal('max_rate_of_change'),
      channel,
      window,
      max_delta_per_sec: z.number().positive(),
    }),
    z.strictObject({
      ...base,
      type: z.literal('packet_loss_ratio'),
      max_ratio: z.number().min(0).max(1),
    }),
  ])
  .superRefine((rule, ctx) => {
    if (rule.type === 'steady_state_band' && rule.min >= rule.max)
      ctx.addIssue({ code: 'custom', message: 'Empty pressure band' })
    if (
      rule.type === 'rise_time' &&
      (rule.max_duration_ms > rule.window.to_ms ||
        rule.window.from_ms < 0 ||
        rule.max_duration_ms < rule.window.from_ms)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Rise deadline must be observed inside the ignition window',
      })
  })
const specSchema = z
  .strictObject({
    spec_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/),
    description: z.string().min(1),
    requirements: z.array(ruleSchema).min(1).max(100),
  })
  .refine(
    (s) => new Set(s.requirements.map((r) => r.id)).size === s.requirements.length,
    'Duplicate requirement ID',
  )
export type Rule = z.infer<typeof ruleSchema>
export type Specification = z.infer<typeof specSchema> & {
  id: string
  yaml: string
  sha256: string
}

export function parseSpecification(yaml: string): Specification {
  if (Buffer.byteLength(yaml) > 256 * 1024) throw Error('Specification exceeds 256 KiB')
  const value = specSchema.parse(load(yaml, { schema: JSON_SCHEMA, maxAliases: 0, maxDepth: 12 }))
  return {
    ...value,
    id: value.spec_id,
    yaml,
    sha256: createHash('sha256').update(yaml, 'utf8').digest('hex'),
  }
}

export async function specifications(directory: string) {
  const result = new Map<string, Specification>()
  for (const file of (await readdir(directory)).filter((f) => f.endsWith('.yaml')).sort()) {
    const spec = parseSpecification(await readFile(path.join(directory, file), 'utf8'))
    if (file !== `${spec.id}.yaml`) throw Error(`Specification ID and filename differ in ${file}`)
    result.set(spec.id, spec)
  }
  if (!result.size) throw Error('At least one qualification specification is required')
  return result
}
