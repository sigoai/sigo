import { z } from "zod";

export const larkChangesSchema: z.ZodObject<{
  connection: z.ZodUUID;
  enabled: z.ZodBoolean;
  atRisk: z.ZodNumber;
  removeAt: z.ZodNullable<z.ZodNumber>;
}> = z.object({
  connection: z.uuid(),
  enabled: z.boolean(),
  atRisk: z.int().nonnegative(),
  removeAt: z.int().nullable(),
});

const disable: z.ZodObject<{ connection: z.ZodUUID; action: z.ZodLiteral<"disable"> }> =
  z.strictObject({ connection: z.uuid(), action: z.literal("disable") });
const remove: z.ZodObject<{
  connection: z.ZodUUID;
  action: z.ZodLiteral<"remove">;
  atRisk: z.ZodNumber;
}> = z.strictObject({
  connection: z.uuid(),
  action: z.literal("remove"),
  atRisk: z.int().nonnegative(),
});
const cancel: z.ZodObject<{
  connection: z.ZodUUID;
  action: z.ZodLiteral<"cancel">;
  removeAt: z.ZodNumber;
}> = z.strictObject({ connection: z.uuid(), action: z.literal("cancel"), removeAt: z.int() });
export const larkChangeSchema: z.ZodDiscriminatedUnion<
  [typeof disable, typeof remove, typeof cancel],
  "action"
> = z.discriminatedUnion("action", [disable, remove, cancel]);
