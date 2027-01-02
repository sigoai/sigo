import { larkProofSchema } from "@sigo/accounts/contract";
import { z } from "zod";

import { workspaceIdSchema } from "./foundation.ts";
import { invitationTokenSchema } from "./invitations.ts";
import { workspaceAddressValueSchema } from "./workspace-address.ts";

export const larkAccessSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  company: z.ZodString;
  deadline: z.ZodNumber;
  status: z.ZodEnum<{ pending: "pending"; paused: "paused" }>;
  removed: z.ZodBoolean;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  key: z.string(),
  company: z.string(),
  deadline: z.int(),
  status: z.enum(["pending", "paused"]),
  removed: z.boolean(),
});

export const larkAccessListSchema: z.ZodObject<{
  workspaces: z.ZodArray<typeof larkAccessSchema>;
}> = z.object({ workspaces: z.array(larkAccessSchema) });

export const larkTargetSchema: z.ZodUnion<
  [
    z.ZodObject<{ workspaceId: z.ZodString; link: z.ZodOptional<z.ZodLiteral<true>> }>,
    z.ZodObject<{ address: z.ZodString; link: z.ZodOptional<z.ZodLiteral<true>> }>,
    z.ZodObject<{ token: z.ZodString; verify: z.ZodOptional<z.ZodLiteral<true>> }>,
  ]
> = z.union([
  z.strictObject({ workspaceId: workspaceIdSchema, link: z.literal(true).optional() }),
  z.strictObject({ address: workspaceAddressValueSchema, link: z.literal(true).optional() }),
  z.strictObject({ token: invitationTokenSchema, verify: z.literal(true).optional() }),
]);
/** What a sign-in link leads to. Only someone signed in learns which Workspace it is. */
export const larkAddressSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      available: z.ZodLiteral<true>;
      name: z.ZodString;
      workspace: z.ZodOptional<z.ZodObject<{ id: z.ZodString; member: z.ZodBoolean }>>;
    }>,
    z.ZodObject<{ available: z.ZodLiteral<false> }>,
  ]
> = z.discriminatedUnion("available", [
  z.object({
    available: z.literal(true),
    name: z.string(),
    workspace: z.object({ id: workspaceIdSchema, member: z.boolean() }).optional(),
  }),
  z.object({ available: z.literal(false) }),
]);
export type LarkTarget = z.infer<typeof larkTargetSchema>;
export const larkHandoffSchema: z.ZodObject<{ handoff: z.ZodString; workspace: z.ZodString }> =
  z.object({ handoff: z.string().min(1), workspace: workspaceIdSchema });
export const larkDecisionResultSchema: z.ZodUnion<
  [
    typeof larkHandoffSchema,
    z.ZodObject<{ mobile: z.ZodUUID; workspace: z.ZodString }>,
    z.ZodObject<{ linked: z.ZodLiteral<true>; workspace: z.ZodOptional<z.ZodString> }>,
    z.ZodObject<{ conflict: z.ZodString; pending: z.ZodString }>,
  ]
> = z.union([
  larkHandoffSchema,
  z.object({ mobile: z.uuid(), workspace: workspaceIdSchema }),
  z.object({ linked: z.literal(true), workspace: workspaceIdSchema.optional() }),
  z.object({ conflict: z.string(), pending: larkProofSchema }),
]);
