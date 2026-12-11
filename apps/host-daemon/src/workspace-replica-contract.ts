import { readRelayOrigin } from "@sigo/relay/contract";
import {
  accountIdSchema,
  workspaceIdSchema,
  workspaceSchema,
  type Workspace,
} from "@sigo/workspaces/contract";
import { z } from "zod";

export const workspaceReplicaPath = "/workspace-replica/v1";
const serviceOrigin = z
  .string()
  .max(2048)
  .refine((value) => readRelayOrigin(value)?.origin === value);
const accountCredential = z.object({
  service: serviceOrigin,
  token: z.string().min(1).max(4096).optional(),
});

interface ReplicaServiceCredential {
  service: string;
  token?: string | undefined;
}

export type WorkspaceReplicaRequest =
  | (ReplicaServiceCredential & { action: "catalog" })
  | (ReplicaServiceCredential & { action: "select"; id: string })
  | { action: "forget"; service: string; accountId: string; receiptId: string };

export const workspaceReplicaRequest: z.ZodType<WorkspaceReplicaRequest> = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ ...accountCredential.shape, action: z.literal("catalog") }),
    z.strictObject({
      ...accountCredential.shape,
      action: z.literal("select"),
      id: workspaceIdSchema,
    }),
    z.strictObject({
      action: z.literal("forget"),
      service: serviceOrigin,
      accountId: accountIdSchema,
      receiptId: z.string().min(1).max(64),
    }),
  ],
);

export const workspaceReplicaAge: z.ZodObject<{ syncedAt: z.ZodNumber; ageMs: z.ZodNumber }> =
  z.strictObject({
    syncedAt: z.number().int().nonnegative(),
    ageMs: z.number().int().nonnegative(),
  });

const workspaceReplicaCatalog = z.strictObject({
  type: z.literal("catalog"),
  workspaces: z.array(workspaceSchema),
  defaultId: workspaceIdSchema.nullable(),
  cache: workspaceReplicaAge,
});

export type WorkspaceReplicaReply =
  | {
      type: "catalog";
      workspaces: Workspace[];
      defaultId: string | null;
      cache: z.infer<typeof workspaceReplicaAge>;
    }
  | { type: "ok" }
  | {
      type: "error";
      code: "usage" | "failed" | "sign_in_required" | "account_mismatch" | "sync_pending";
      message: string;
    };

export const workspaceReplicaReply: z.ZodType<WorkspaceReplicaReply> = z.discriminatedUnion(
  "type",
  [
    workspaceReplicaCatalog,
    z.strictObject({ type: z.literal("ok") }),
    z.strictObject({
      type: z.literal("error"),
      code: z.enum(["usage", "failed", "sign_in_required", "account_mismatch", "sync_pending"]),
      message: z.string(),
    }),
  ],
);
