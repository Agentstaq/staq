import { z } from "zod";

const EVERY_AI_READS = new Set(["type", "description", "enum", "items", "properties", "required", "minItems", "maxItems"]);

type JsonSchema = Record<string, unknown>;

export function plain(schema: JsonSchema): JsonSchema {
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([keyword]) => EVERY_AI_READS.has(keyword))
      .map(([keyword, value]) => {
        if (keyword === "properties") {
          const properties = Object.entries(value as Record<string, JsonSchema>);
          return [keyword, Object.fromEntries(properties.map(([name, property]) => [name, plain(property)]))];
        }
        return [keyword, keyword === "items" ? plain(value as JsonSchema) : value];
      })
  );
}

export function readableByEveryAi<Shape extends z.ZodRawShape>(shape: Shape) {
  const schema = z.object(shape);
  const standard = schema["~standard"];
  return {
    "~standard": {
      version: 1 as const,
      vendor: "staq",
      validate: standard.validate,
      types: undefined as unknown as { input: z.input<typeof schema>; output: z.output<typeof schema> },
      jsonSchema: {
        input: () => plain(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema),
        output: () => plain(z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as JsonSchema),
      },
    },
  };
}
