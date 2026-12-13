import { z } from "zod"

type JsonSchema = Record<string, unknown>
type Converter = (options: unknown) => JsonSchema

function withoutDialect(json: JsonSchema): JsonSchema {
  const rest = { ...json }
  delete rest.$schema
  return rest
}

/**
 * The same zod schema, except that its JSON Schema leaves out "$schema". Zod
 * writes the dialect's URL into every schema it converts, so tools/list
 * repeated it in each tool's input and output schema: about 1,200 tokens over
 * 44 tools, for the dialect MCP assumes anyway when "$schema" is absent
 * (JSON Schema 2020-12). Validation is untouched.
 */
export function withoutSchemaDialect<T extends z.ZodType>(schema: T): T {
  return new Proxy(schema, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (prop !== "~standard") return value
      const standard = value as { jsonSchema?: { input: Converter; output: Converter } }
      const jsonSchema = standard.jsonSchema
      if (!jsonSchema) return value
      return {
        ...standard,
        jsonSchema: {
          input: (options: unknown) => withoutDialect(jsonSchema.input(options)),
          output: (options: unknown) => withoutDialect(jsonSchema.output(options)),
        },
      }
    },
  })
}

/**
 * A tool's inputSchema or outputSchema, as registerTool takes it (a zod schema
 * or a raw shape of zod fields, which the SDK would wrap in z.object()), with
 * "$schema" left out of its JSON Schema.
 */
export function dialectFreeSchema(schema: unknown): unknown {
  if (schema === undefined || schema === null || typeof schema !== "object") return schema
  const zodSchema = "~standard" in schema
    ? schema as z.ZodType
    : z.object(schema as z.ZodRawShape)
  return withoutSchemaDialect(zodSchema)
}
