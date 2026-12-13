import { z } from "zod";

/**
 * The party holding control. `device`: a Trusted device taking control via Host daemon, where `name` is its display name on the environment (may be unnamed);
 * `computer`: the Local workbench connected directly to core on the environment, shown across clients as "This computer".
 */
export const controlHolderSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      kind: z.ZodLiteral<"device">;
      name: z.ZodNullable<z.ZodString>;
    }>,
    z.ZodObject<{
      kind: z.ZodLiteral<"computer">;
    }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), name: z.string().max(256).nullable() }),
  z.object({ kind: z.literal("computer") }),
]);
export type ControlHolder = z.infer<typeof controlHolderSchema>;
