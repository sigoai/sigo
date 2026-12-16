import {
  oc,
  type ContractProcedure,
  type ErrorMapItem,
  type Meta,
  type Schema,
} from "@orpc/contract";
import { z } from "zod";

import {
  followUpCommentQuotesSchema,
  followUpKindSchema,
  postFollowUpCommentSchema,
  type FollowUpCommentQuote,
  type FollowUpKind,
  type PostFollowUpComment,
} from "./follow-up-comment-contract.ts";
import {
  explainerCommitSchema,
  explainerRepositoryIdentitySchema,
  type ExplainerOrigin,
} from "./origin-contract.ts";
import { selectionAnchorSchema, type SelectionAnchor } from "./selection-contract.ts";

const digest = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
const signature = z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/);
const deviceKeySchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: digest,
  y: digest,
});
const keyFields = { id: z.uuid(), followUpId: z.uuid() };
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const questionFields = {
  version: revision,
  htmlDigest: digest,
  sourceNoteDigest: digest,
  anchor: selectionAnchorSchema,
  question: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => value === value.trim()),
};

export interface FollowUpLaunchSource {
  repositoryIdentity: string;
  commit: string;
  agent: "codex" | "claude-code";
}

export interface FollowUpLaunch extends FollowUpLaunchSource {
  capability: string;
}

const launchFields = {
  repositoryIdentity: explainerRepositoryIdentitySchema,
  commit: explainerCommitSchema,
  agent: z.enum(["codex", "claude-code"]),
};

export interface FollowUpAuthorizationRequest extends FollowUpLaunchSource {
  accountId: string;
  intentDigest: string;
}

export interface FollowUpAuthorizationResponse {
  capability: string;
}

export const followUpAuthorizationPath = "/api/explainers/authorize-follow-up";
export const followUpAuthorizationRequestSchema: z.ZodType<
  FollowUpAuthorizationRequest,
  FollowUpAuthorizationRequest
> = z.strictObject({
  accountId: z.string().min(1).max(256),
  intentDigest: digest,
  ...launchFields,
});
export const followUpAuthorizationResponseSchema: z.ZodType<
  FollowUpAuthorizationResponse,
  FollowUpAuthorizationResponse
> = z.object({
  capability: z.uuid(),
});
export const followUpLaunchSchema: z.ZodType<FollowUpLaunch, FollowUpLaunch> = z.object({
  ...launchFields,
  capability: z.uuid(),
});

export function followUpLaunchSource(
  origin: ExplainerOrigin | undefined,
): FollowUpLaunchSource | undefined {
  const identity = origin?.repository?.identity;
  const commit = origin?.repository?.commit;
  const agent = origin?.conversation?.agent;
  if (!identity || !commit || !agent) return undefined;
  return { repositoryIdentity: identity, commit, agent };
}

const followUpIntentSchema = z
  .object({
    ...keyFields,
    ...questionFields,
    revision,
    environmentId: z.string().min(1).max(128),
    kind: followUpKindSchema.optional(),
    commentQuotes: followUpCommentQuotesSchema.optional(),
  })
  .refine(({ kind, commentQuotes }) => kind !== "code-check" || !commentQuotes?.length, {
    message: "Code checks cannot include comment quotes",
  });

export const followUpResponderSchema: z.ZodType<FollowUpResponder, FollowUpResponder> = z.enum([
  "original-conversation",
  "new-agent",
]);
export type FollowUpResponder = "original-conversation" | "new-agent";

export const followUpChoiceSchema: z.ZodType<string, string> = z.string().trim().min(1).max(120);
export const followUpChoicesSchema: z.ZodType<string[], string[]> = z
  .array(followUpChoiceSchema)
  .max(4);

export interface FollowUpResponderProbeRequest {
  coreId: string;
  terminalAddress: string;
  agent: "codex" | "claude-code";
  conversationId: string;
}

export interface FollowUpResponderProbeResponse {
  responder: FollowUpResponder;
  busy: boolean;
}

export const followUpResponderProbePath = "/api/explainers/probe-follow-up-responder";
export const followUpResponderProbeRequestSchema: z.ZodType<
  FollowUpResponderProbeRequest,
  FollowUpResponderProbeRequest
> = z.strictObject({
  coreId: z.string().min(1).max(256),
  terminalAddress: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => !value.includes("/")),
  agent: z.enum(["codex", "claude-code"]),
  conversationId: z.string().min(1).max(256),
});
export const followUpResponderProbeResponseSchema: z.ZodType<
  FollowUpResponderProbeResponse,
  FollowUpResponderProbeResponse
> = z.object({
  responder: followUpResponderSchema,
  busy: z.boolean(),
});

export const signedFollowUpSchema: z.ZodType<SignedFollowUp, SignedFollowUp> =
  followUpIntentSchema.extend({
    publicKey: deviceKeySchema,
    signature,
    launch: followUpLaunchSchema.optional(),
    expectedResponder: followUpResponderSchema.optional(),
  });

export type FollowUpFailure =
  | "untrusted-device"
  | "invalid-proof"
  | "source-unavailable"
  | "repository-unavailable"
  | "agent-unavailable"
  | "launch-unconfirmed"
  | "agent-exited";
export const followUpFailureSchema: z.ZodType<FollowUpFailure, FollowUpFailure> = z.enum([
  "untrusted-device",
  "invalid-proof",
  "source-unavailable",
  "repository-unavailable",
  "agent-unavailable",
  "launch-unconfirmed",
  "agent-exited",
]);

interface FollowUpTerminal {
  coreId: string;
  address: string;
}
export const followUpTerminalSchema: z.ZodType<FollowUpTerminal, FollowUpTerminal> = z.object({
  coreId: z.string().min(1).max(256),
  address: z.string().min(1).max(256),
});
export const followUpAnswerSchema: z.ZodType<string, string> = z.string().trim().min(1).max(8000);

export interface FollowUpTurn {
  question: string;
  answer: string;
  kind: "answered" | "needs-you";
  responder: FollowUpResponder;
  choices?: string[] | undefined;
  createdAt: number;
}
export const followUpTurnSchema: z.ZodType<FollowUpTurn, FollowUpTurn> = z.object({
  question: z.string().min(1).max(4000),
  answer: followUpAnswerSchema,
  kind: z.enum(["answered", "needs-you"]),
  responder: followUpResponderSchema,
  choices: followUpChoicesSchema.optional(),
  createdAt: z.number().int().nonnegative(),
});

export const EXPLAINER_FOLLOW_UP_INBOX_COLLECTION = "explainer-follow-up-inbox";

export type ExplainerFollowUpInboxItem = {
  followUpId: string;
  explainerId: string;
  explainerTitle: string;
  status: "needs-you" | "answered";
  responder: FollowUpResponder;
  agent?: "claude-code" | "codex" | undefined;
  question: string;
  preview: string;
  choices?: string[] | undefined;
  updatedAt: number;
  readAt?: number | null | undefined;
};

export const explainerFollowUpInboxItemSchema: z.ZodType<
  ExplainerFollowUpInboxItem,
  ExplainerFollowUpInboxItem
> = z.object({
  followUpId: z.uuid(),
  explainerId: z.uuid(),
  explainerTitle: z.string(),
  status: z.enum(["needs-you", "answered"]),
  responder: followUpResponderSchema,
  agent: z.enum(["claude-code", "codex"]).optional(),
  question: z.string().min(1).max(4000),
  preview: z.string().min(1).max(400),
  choices: followUpChoicesSchema.optional(),
  updatedAt: z.number().int().nonnegative(),
  readAt: z.number().int().nonnegative().nullable().optional(),
});

export const followUpSchema: z.ZodType<FollowUp, FollowUp> = followUpIntentSchema.extend({
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative().optional(),
  readAt: z.number().int().nonnegative().nullable().optional(),
  status: z.enum(["waiting", "withdrawn", "active", "needs-you", "answered", "failed"]),
  responder: followUpResponderSchema.optional(),
  expectedResponder: followUpResponderSchema.optional(),
  terminal: followUpTerminalSchema.optional(),
  answer: followUpAnswerSchema.optional(),
  choices: followUpChoicesSchema.optional(),
  turns: z.array(followUpTurnSchema).optional(),
  failure: followUpFailureSchema.optional(),
  publishedVersion: revision.optional(),
  postedCommentThreadIds: z.array(z.uuid()).optional(),
  checkedAt: z.number().int().nonnegative().optional(),
  checkedCommit: explainerCommitSchema.optional(),
  requiresRetargetAuthorization: z.literal(true).optional(),
});
export const followUpListSchema: z.ZodType<FollowUpList, FollowUpList> = z.object({
  items: z.array(followUpSchema),
});
const withdrawFollowUpSchema = z.object({ ...keyFields, revision });
const readFollowUpSchema = z.object({ ...keyFields });

export interface FollowUpIntent {
  id: string;
  followUpId: string;
  version: number;
  htmlDigest: string;
  sourceNoteDigest: string;
  anchor: SelectionAnchor;
  question: string;
  revision: number;
  environmentId: string;
  kind?: FollowUpKind | undefined;
  commentQuotes?: FollowUpCommentQuote[] | undefined;
}
export interface SignedFollowUp extends FollowUpIntent {
  publicKey: { kty: "EC"; crv: "P-256"; x: string; y: string };
  signature: string;
  launch?: FollowUpLaunch | undefined;
  expectedResponder?: FollowUpResponder | undefined;
}
export interface FollowUp extends FollowUpIntent {
  createdAt: number;
  updatedAt?: number | undefined;
  readAt?: number | null | undefined;
  status: "waiting" | "withdrawn" | "active" | "needs-you" | "answered" | "failed";
  responder?: FollowUpResponder | undefined;
  expectedResponder?: FollowUpResponder | undefined;
  terminal?: z.infer<typeof followUpTerminalSchema> | undefined;
  answer?: string | undefined;
  choices?: string[] | undefined;
  turns?: FollowUpTurn[] | undefined;
  failure?: FollowUpFailure | undefined;
  publishedVersion?: number | undefined;
  postedCommentThreadIds?: string[] | undefined;
  checkedAt?: number | undefined;
  checkedCommit?: string | undefined;
  requiresRetargetAuthorization?: true | undefined;
}
export interface FollowUpList {
  items: FollowUp[];
}
export interface WithdrawFollowUp {
  id: string;
  followUpId: string;
  revision: number;
}
export interface ReadFollowUp {
  id: string;
  followUpId: string;
}

type FollowUpError =
  | "NOT_FOUND"
  | "FOLLOW_UP_CONFLICT"
  | "INVALID_FOLLOW_UP_PROOF"
  | "COMPUTER_UNAVAILABLE"
  | "FOLLOW_UP_LIMIT"
  | "STORAGE_UNAVAILABLE";
const followUpErrors: Record<FollowUpError, { status: number; message: string }> = {
  NOT_FOUND: { status: 404, message: "Explainer or follow-up not found" },
  FOLLOW_UP_CONFLICT: { status: 409, message: "The follow-up has changed" },
  INVALID_FOLLOW_UP_PROOF: { status: 403, message: "Could not verify this follow-up" },
  COMPUTER_UNAVAILABLE: { status: 403, message: "Choose a linked Computer" },
  FOLLOW_UP_LIMIT: { status: 409, message: "This Explainer has reached its follow-up limit" },
  STORAGE_UNAVAILABLE: { status: 503, message: "Explainer storage is unavailable" },
};
export type FollowUpResult<T> = { ok: true; value: T } | { ok: false; code: FollowUpError };

type Procedure<I, O> = ContractProcedure<
  z.ZodType<I, I>,
  z.ZodType<O, O>,
  Record<FollowUpError, ErrorMapItem<Schema<unknown, unknown>>>,
  Meta
>;
const api = oc.errors(followUpErrors);
export const followUpContract: {
  list: Procedure<{ id: string }, FollowUpList>;
  enqueue: Procedure<SignedFollowUp, FollowUp>;
  retarget: Procedure<SignedFollowUp, FollowUp>;
  reply: Procedure<SignedFollowUp, FollowUp>;
  withdraw: Procedure<WithdrawFollowUp, FollowUp>;
  markRead: Procedure<ReadFollowUp, FollowUp>;
  postComment: Procedure<PostFollowUpComment, FollowUp>;
} = {
  list: api
    .route({ method: "GET", path: "/{id}/follow-ups" })
    .input(z.object({ id: z.uuid() }))
    .output(followUpListSchema),
  enqueue: api
    .route({ method: "POST", path: "/{id}/follow-ups", successStatus: 201 })
    .input(signedFollowUpSchema)
    .output(followUpSchema),
  retarget: api
    .route({ method: "POST", path: "/{id}/follow-ups/{followUpId}/retarget" })
    .input(signedFollowUpSchema)
    .output(followUpSchema),
  reply: api
    .route({ method: "POST", path: "/{id}/follow-ups/{followUpId}/reply" })
    .input(signedFollowUpSchema)
    .output(followUpSchema),
  withdraw: api
    .route({ method: "POST", path: "/{id}/follow-ups/{followUpId}/withdraw" })
    .input(withdrawFollowUpSchema)
    .output(followUpSchema),
  markRead: api
    .route({ method: "POST", path: "/{id}/follow-ups/{followUpId}/read" })
    .input(readFollowUpSchema)
    .output(followUpSchema),
  postComment: api
    .route({ method: "POST", path: "/{id}/follow-ups/{followUpId}/post-comment" })
    .input(postFollowUpCommentSchema)
    .output(followUpSchema),
};

export const FOLLOW_UPS_PATH_PATTERN: RegExp =
  /^\/v1\/explainers\/[\da-f-]{36}\/follow-ups(?:\/[\da-f-]{36}\/(?:retarget|withdraw|reply|read|post-comment))?$/i;
