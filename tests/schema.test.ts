import { describe, it, expect } from "vitest"
import { z } from "zod"
import { dialectFreeSchema, withoutSchemaDialect } from "../src/utils/schema.js"

type Standard = {
  validate: (value: unknown) => unknown
  jsonSchema: { input: (o: unknown) => Record<string, unknown>; output: (o: unknown) => Record<string, unknown> }
}
const standard = (schema: unknown): Standard => (schema as { "~standard": Standard })["~standard"]

describe("withoutSchemaDialect", () => {
  const schema = z.object({ x: z.number().int().describe("X"), mode: z.enum(["a", "b"]).optional().default("a") })

  it("leaves $schema out of both JSON Schemas and keeps everything else", () => {
    const original = standard(schema).jsonSchema.input({ target: "draft-2020-12" })
    const stripped = standard(withoutSchemaDialect(schema)).jsonSchema.input({ target: "draft-2020-12" })
    expect(original).toHaveProperty("$schema")
    expect(stripped).not.toHaveProperty("$schema")
    const { $schema: _dropped, ...rest } = original
    expect(stripped).toEqual(rest)
    expect(standard(withoutSchemaDialect(schema)).jsonSchema.output({ target: "draft-2020-12" }))
      .not.toHaveProperty("$schema")
  })

  it("still validates", () => {
    const wrapped = withoutSchemaDialect(schema)
    expect(wrapped.safeParse({ x: 1 }).success).toBe(true)
    expect(wrapped.safeParse({ x: "1" }).success).toBe(false)
    expect(standard(wrapped).validate({ x: 2.5 })).toHaveProperty("issues")
  })
})

describe("dialectFreeSchema", () => {
  it("wraps a raw shape the way the SDK would, in z.object()", () => {
    const schema = dialectFreeSchema({ name: z.string() }) as z.ZodType
    expect(schema.safeParse({ name: "a" }).success).toBe(true)
    expect(standard(schema).jsonSchema.input({ target: "draft-2020-12" })).toMatchObject({
      type: "object", properties: { name: { type: "string" } }, required: ["name"],
    })
  })

  it("passes undefined through", () => {
    expect(dialectFreeSchema(undefined)).toBeUndefined()
  })
})
