import { larkProofSchema } from "@sigo/accounts/contract";
import { parsePageAddress } from "@sigo/commands";
import { z } from "zod";

import { workspaceIdSchema } from "./foundation.ts";
import { invitationTokenSchema } from "./invitations.ts";
import { workspaceAddressValueSchema } from "./workspace-address.ts";

export const larkAccessSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  address: z.ZodOptional<z.ZodString>;
  company: z.ZodString;
  deadline: z.ZodNumber;
  status: z.ZodEnum<{ pending: "pending"; paused: "paused" }>;
  removed: z.ZodBoolean;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  key: z.string(),
  /** An older Service does not send it. */
  address: z.string().optional(),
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

/** Read only the selected site's links. A pasted URL must never choose a different Service. */
export function readLarkInput(
  input: string,
  service: URL,
  webOrigin: string | undefined,
  defaultService: URL | undefined,
): string | undefined {
  const text = input.trim();
  if (!text.includes("/")) {
    return /^[a-z0-9-]+$/i.test(text)
      ? workspaceAddressValueSchema.safeParse(text).data
      : undefined;
  }
  if (!webOrigin || /[\s\\]/.test(text)) return;
  // URL normalizes dot segments before exposing pathname. A pasted link must name its target directly.
  if (/\/(?:\.|%2e){1,2}(?:[/?#]|$)/i.test(text)) return;
  const site = new URL(webOrigin);
  if (site.protocol !== "https:" && site.protocol !== "http:") return;
  let link: URL;
  try {
    link = new URL(/^https?:\/\//i.test(text) ? text : site.protocol + "//" + text);
  } catch {
    return;
  }
  if (link.origin !== site.origin || link.username || link.password) return;
  const services = link.searchParams.getAll("service");
  if (services.length > 1 || (services[0] ?? defaultService?.origin) !== service.origin) return;
  const path = link.pathname.replace(/\/$/, "");
  const signIn = /^\/lark\/([a-z0-9-]+)$/i.exec(path);
  if (signIn) return workspaceAddressValueSchema.safeParse(signIn[1]).data;
  const page = parsePageAddress(path + link.search);
  return "address" in page ? workspaceAddressValueSchema.safeParse(page.address).data : undefined;
}
