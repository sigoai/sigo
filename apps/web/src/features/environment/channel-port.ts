import { deviceLabelSchema } from "@sigo/access/contract";
import {
  channelKeyCertificateSchema,
  deviceKeySchema,
  isAccountToken,
  topicCursorSchema,
} from "@sigo/relay/contract";
import { terminalInboxSchema, terminalPreviewsRequestSchema } from "@sigo/terminals/contract";
import { z } from "zod";

export const channelScopeSchema = z.object({
  service: z.url().refine((value) => /^https?:/.test(value) && new URL(value).origin === value),
  accountId: z.string().min(1).max(256),
  environmentId: z.guid(),
  identityPin: z.string().max(128),
  certificate: channelKeyCertificateSchema.optional(),
  label: deviceLabelSchema.optional(),
});
export type ChannelScope = z.infer<typeof channelScopeSchema>;

const localScopeSchema = z.object({
  type: z.literal("local"),
  environmentId: z.guid(),
  origin: z.url(),
  desktop: z.boolean(),
});
export type LocalChannelScope = z.infer<typeof localScopeSchema>;
export type WorkbenchChannelScope = ChannelScope | LocalChannelScope;

export { LocalOwnerRequired } from "@sigo/relay/channel-client";

export const prioritySchema = z.enum([
  "control",
  "interactive-terminal",
  "metadata",
  "background-terminal",
  "bulk",
]);
const route = z
  .string()
  .max(512)
  .regex(/^\/api\/[a-z0-9/_-]+$/);
export const reviewSchema = z.object({
  code: z.string(),
  expiresAt: z.number().int(),
});
export const refusalSchema = z.enum([
  "not_in_account",
  "grant_rejected",
  "device_revoked",
  "approval_denied",
]);
const grantKey = deviceKeySchema;
// Structured clones from another Worker or Node's MessagePort can use a different realm.
const transferredBytes = z.custom<ArrayBuffer>(
  (value) => Object.prototype.toString.call(value) === "[object ArrayBuffer]",
);
export const operationInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["pull", "cancel"]) }),
  z.object({ kind: z.literal("send"), bytes: transferredBytes }),
]);
export const operationOutput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("head"),
    status: z.number().int().min(200).max(599),
    headers: z.record(z.string(), z.string()),
  }),
  z.object({ kind: z.literal("data"), bytes: transferredBytes }),
  z.object({ kind: z.enum(["end", "sent"]) }),
  z.object({
    kind: z.literal("error"),
    error: z.enum([
      "closed",
      "update-required",
      "pending-approval",
      "local-owner-required",
      "revoked",
    ]),
  }),
]);

const id = z.guid();
export const channelPortPhaseSchema = z.enum([
  "carrier-connected",
  "handshake-complete",
  "first-snapshot:inbox",
  "live:inbox",
  "resumed",
]);
const claimsSchema = z.object({ sub: z.string(), iss: z.string(), exp: z.number() });

export function channelAccountId(token: string, service: string): string | undefined {
  try {
    const payload = token.split(".")[1]?.replaceAll("-", "+").replaceAll("_", "/");
    if (!payload) return;
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(payload), (byte) => byte.charCodeAt(0)),
    );
    const claims = claimsSchema.parse(JSON.parse(json));
    if (claims.iss === service && claims.exp * 1000 > Date.now()) return claims.sub;
  } catch {
    // Relay authenticates credentials. Reject malformed or out-of-scope credentials here.
  }
}

const credentialSchema = z.object({
  relay: z.url(),
  token: z.string().refine(isAccountToken),
  online: z.boolean().optional(),
  certificate: channelKeyCertificateSchema.optional(),
});
export type CarrierCredential = z.infer<typeof credentialSchema>;

/**
 * Protobuf method of each subscription that tabs share, besides the Inbox that every tab follows.
 * Literals, so a target's method selects the type of its parameters; a test compares them to the descriptors.
 */
export const ENVIRONMENT_TOPIC = "/sigo.environment.v1.EnvironmentStreamService/StreamEnvironment";
export const LAYOUTS_TOPIC = "/sigo.layout.v1.LayoutService/WatchLayout";
export const TERMINAL_PREVIEWS_TOPIC =
  "/sigo.terminals.v1.TerminalDirectoryService/StreamTerminalPreviews";

const valueTopicTarget = z.discriminatedUnion("method", [
  z.object({ method: z.literal(ENVIRONMENT_TOPIC) }),
  z.object({
    method: z.literal(LAYOUTS_TOPIC),
    params: z.object({ coreIds: z.array(z.string().min(1).max(256)).min(1).max(64) }),
  }),
  z.object({
    method: z.literal(TERMINAL_PREVIEWS_TOPIC),
    params: terminalPreviewsRequestSchema,
  }),
]);
export type ValueTopicTarget = z.infer<typeof valueTopicTarget>;

export const channelPortInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("attach"),
    id,
    scope: z.union([localScopeSchema, channelScopeSchema]),
    visible: z.boolean().optional(),
    warm: z.enum(["recent", "pointer", "focus", "notification"]).optional(),
  }),
  z.object({ kind: z.literal("visibility"), id, visible: z.boolean() }),
  z.object({
    kind: z.literal("demand"),
    id,
    demand: z.enum(["current", "recent", "pointer", "focus", "notification"]),
  }),
  z.object({
    kind: z.literal("topic-open"),
    id,
    request: id,
    target: valueTopicTarget,
    seed: z.object({ cursor: topicCursorSchema, value: z.unknown() }).optional(),
  }),
  z.object({ kind: z.literal("topic-close"), id, request: id }),
  z.object({ kind: z.enum(["detach", "probe", "retire"]), id }),
  z.object({ kind: z.literal("cancel-approval"), id, request: id }),
  z.object({
    kind: z.literal("request"),
    id,
    path: route,
    body: z.unknown(),
    priority: prioritySchema,
  }),
  z.object({
    kind: z.literal("upgrade"),
    id,
    path: route,
    priority: prioritySchema,
    maxMessageBytes: z
      .number()
      .int()
      .positive()
      .max(64 * 1024 * 1024),
  }),
  z.object({
    kind: z.literal("proto-stream"),
    id,
    priority: prioritySchema,
    compressible: z.boolean().optional(),
    metadata: z.array(z.number().int().min(0).max(255)).max(4096).optional(),
  }),
  z.object({ kind: z.literal("local-carrier"), id, request: id }),
  z.object({ kind: z.literal("grant"), id, request: id, grant: z.string().optional() }),
  z.object({
    kind: z.literal("credentials"),
    id,
    request: id,
    credential: credentialSchema.optional(),
    refusal: refusalSchema.optional(),
  }),
]);

export const channelPortOutputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("credentials"), id, request: id }),
  z.object({ kind: z.literal("grant"), id, request: id, key: grantKey }),
  z.object({ kind: z.literal("local-carrier"), id, request: id }),
  z.object({ kind: z.literal("approval-canceled"), id, request: id, ok: z.boolean() }),
  z.object({
    kind: z.literal("approval"),
    id,
    review: reviewSchema.optional(),
    refusal: refusalSchema.optional(),
  }),
  z.object({
    kind: z.literal("status"),
    id,
    state: z.object({
      status: z.enum(["connecting", "live", "offline", "update-required", "pending-approval"]),
      failure: z.enum(["revoked", "certificate", "owner-required", "unreachable"]).optional(),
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
  z.object({
    kind: z.literal("topic-state"),
    id,
    request: id,
    state: z.object({
      value: z.unknown().optional(),
      cursor: topicCursorSchema.optional(),
      live: z.boolean(),
      unavailable: z.boolean().optional(),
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
