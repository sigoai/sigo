import {
  channelKeyCertificateSchema,
  isAccountToken,
  topicCursorSchema,
} from "@sigo/relay/contract";
import { terminalInboxSchema } from "@sigo/terminals/contract";
import { z } from "zod";

export const channelScopeSchema = z.object({
  service: z.url().refine((value) => /^https?:/.test(value) && new URL(value).origin === value),
  accountId: z.string().min(1).max(256),
  environmentId: z.guid(),
  identityPin: z.string().max(128),
  certificate: channelKeyCertificateSchema,
});
export type ChannelScope = z.infer<typeof channelScopeSchema>;

const id = z.guid();
export const channelPortPhaseSchema = z.enum([
  "carrier-connected",
  "handshake-complete",
  "first-snapshot:inbox",
  "live:inbox",
  "resumed",
]);
const credentialSchema = z.object({ relay: z.url(), token: z.string().refine(isAccountToken) });
export type CarrierCredential = z.infer<typeof credentialSchema>;

export const channelPortInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("attach"), id, scope: channelScopeSchema }),
  z.object({ kind: z.enum(["detach", "probe", "retire"]), id }),
  z.object({
    kind: z.literal("credentials"),
    id,
    request: id,
    credential: credentialSchema.optional(),
  }),
]);

export const channelPortOutputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("credentials"), id, request: id }),
  z.object({
    kind: z.literal("status"),
    id,
    state: z.object({
      status: z.enum(["connecting", "live", "offline", "update-required", "pending-approval"]),
      failure: z.enum(["revoked", "certificate"]).optional(),
    }),
  }),
  z.object({
    kind: z.literal("inbox"),
    id,
    state: z.object({
      value: terminalInboxSchema.optional(),
      cursor: topicCursorSchema.optional(),
      live: z.boolean(),
    }),
  }),
  z.object({ kind: z.literal("phase"), id, phase: channelPortPhaseSchema, at: z.number() }),
]);

export type ChannelPortInput = z.infer<typeof channelPortInputSchema>;
export type ChannelPortOutput = z.infer<typeof channelPortOutputSchema>;

export type ChannelPort = Pick<
  MessagePort,
  "addEventListener" | "removeEventListener" | "postMessage" | "start"
>;
