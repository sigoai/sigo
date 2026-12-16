import { z } from "zod";

const nativeId = z.string().min(1).max(256);
const version = z.number().int().positive();

export interface ExplainerRequestActor {
  environmentId: string;
  coreId: string;
  address: string;
  agent?: "claude-code" | "codex" | undefined;
}

const actorShape = {
  environmentId: nativeId,
  coreId: nativeId,
  address: nativeId,
  agent: z.enum(["claude-code", "codex"]).optional(),
};

export type ExplainerPublicRequestKey = {
  id: string;
  version: number;
  requestId: string;
};

export type ExplainerPublicRequestInput = ExplainerPublicRequestKey & {
  actor: ExplainerRequestActor;
};

export type ExplainerPublicRequest = ExplainerPublicRequestInput & {
  title: string;
  thumbnail: boolean;
  createdAt: number;
};

const publicRequestKeyShape = { id: z.uuid(), version, requestId: z.uuid() };
const publicRequestInputShape = { ...publicRequestKeyShape, actor: z.strictObject(actorShape) };
export const explainerPublicRequestKeySchema: z.ZodType<ExplainerPublicRequestKey> =
  z.strictObject(publicRequestKeyShape);
export const explainerPublicRequestInputSchema: z.ZodType<ExplainerPublicRequestInput> =
  z.strictObject(publicRequestInputShape);
export const explainerPublicRequestSchema: z.ZodType<ExplainerPublicRequest> = z.object({
  ...publicRequestInputShape,
  title: z.string(),
  thumbnail: z.boolean(),
  createdAt: z.number().int().nonnegative(),
});

export const EXPLAINER_PUBLIC_REQUEST_COLLECTION = "explainer-public-requests";

export type ExplainerReadActor =
  | (ExplainerRequestActor & { kind: "native"; conversationId?: string | undefined })
  | { kind: "workspace-bot"; workspaceId: string; botId: string };

const readActorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...actorShape, kind: z.literal("native"), conversationId: nativeId.optional() }),
  z.strictObject({ kind: z.literal("workspace-bot"), workspaceId: z.uuid(), botId: nativeId }),
]);

export interface ExplainerReadReceipt {
  receiptId: string;
  id: string;
  version: number;
  actor: ExplainerReadActor;
  workspaceEntryId?: string | undefined;
  taskId?: string | undefined;
  attemptId?: string | undefined;
  readAt: number;
}

export const explainerReadReceiptSchema: z.ZodType<ExplainerReadReceipt> = z.object({
  receiptId: z.uuid(),
  id: z.uuid(),
  version,
  actor: readActorSchema,
  workspaceEntryId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  attemptId: nativeId.optional(),
  readAt: z.number().int().nonnegative(),
});

export const EXPLAINER_AGENT_GUIDANCE = "Check the current code before relying on this Explainer.";

export interface ExplainerAgentRead {
  id: string;
  version: number;
  title: string;
  html: string;
  receiptId: string;
  provenance: {
    authorship: "ai";
    commit: string | null;
    changedFiles: number | null;
    guidance: typeof EXPLAINER_AGENT_GUIDANCE;
  };
}

export const explainerAgentReadSchema: z.ZodType<ExplainerAgentRead> = z.object({
  id: z.uuid(),
  version,
  title: z.string(),
  html: z.string(),
  receiptId: z.uuid(),
  provenance: z.object({
    authorship: z.literal("ai"),
    commit: z
      .string()
      .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
      .nullable(),
    changedFiles: z.number().int().nonnegative().nullable(),
    guidance: z.literal(EXPLAINER_AGENT_GUIDANCE),
  }),
});

export type NativeExplainerCommand =
  | { action: "list" }
  | { action: "inspect"; id: string; workspaceId?: string | undefined }
  | { action: "view"; id: string; version?: number | undefined }
  | {
      action: "read";
      id: string;
      version?: number | undefined;
      actor: Extract<ExplainerReadActor, { kind: "native" }>;
    }
  | {
      action: "public";
      id: string;
      version: number;
      requestId: string;
      actor: ExplainerRequestActor;
    }
  | { action: "delete"; id: string; version: number }
  | { action: "share"; id: string; version: number; workspaceId: string };

const nativeReadActorSchema = z.strictObject({
  ...actorShape,
  kind: z.literal("native"),
  conversationId: nativeId.optional(),
});
const nativeIdShape = { id: z.uuid() };
const nativeTarget = { ...nativeIdShape, version };

export const nativeExplainerCommandSchema: z.ZodType<NativeExplainerCommand> = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ action: z.literal("list") }),
    z.strictObject({
      action: z.literal("inspect"),
      ...nativeIdShape,
      workspaceId: nativeId.optional(),
    }),
    z.strictObject({ action: z.literal("view"), ...nativeIdShape, version: version.optional() }),
    z.strictObject({
      action: z.literal("read"),
      ...nativeIdShape,
      version: version.optional(),
      actor: nativeReadActorSchema,
    }),
    z.strictObject({ action: z.literal("public"), ...publicRequestInputShape }),
    z.strictObject({ action: z.literal("delete"), ...nativeTarget }),
    z.strictObject({ action: z.literal("share"), ...nativeTarget, workspaceId: nativeId }),
  ],
);
