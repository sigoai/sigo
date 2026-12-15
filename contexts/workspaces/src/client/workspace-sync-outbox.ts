import { classifySyncMutationRejection, SyncMutationRejectedError } from "@sigo/sync-client";
import { z } from "zod";

import {
  WORKSPACE_SYNC_ERROR_CODES,
  type WorkspaceMutateInput,
  type WorkspaceSyncErrorCode,
} from "../sync-contract.ts";

export {
  syncOptimisticOpSchema as workspaceOptimisticOpSchema,
  syncPatchConditionSchema as workspacePatchConditionSchema,
  type SyncClientMutateInput as WorkspaceClientMutateInput,
  type SyncOptimisticOp as WorkspaceOptimisticOp,
  type SyncPatchCondition as WorkspacePatchCondition,
} from "@sigo/sync-client";

const syncErrorCodeSchema: z.ZodEnum<{
  UNAUTHORIZED: "UNAUTHORIZED";
  NOT_FOUND: "NOT_FOUND";
  FORBIDDEN: "FORBIDDEN";
  GUEST_READ_ONLY: "GUEST_READ_ONLY";
  INVALID_MUTATION: "INVALID_MUTATION";
  CONFLICT: "CONFLICT";
  STORE_UNAVAILABLE: "STORE_UNAVAILABLE";
}> = z.enum([
  WORKSPACE_SYNC_ERROR_CODES.unauthorized,
  WORKSPACE_SYNC_ERROR_CODES.notFound,
  WORKSPACE_SYNC_ERROR_CODES.forbidden,
  WORKSPACE_SYNC_ERROR_CODES.guestReadOnly,
  WORKSPACE_SYNC_ERROR_CODES.invalidMutation,
  WORKSPACE_SYNC_ERROR_CODES.conflict,
  WORKSPACE_SYNC_ERROR_CODES.storeUnavailable,
]);

export const workspaceMutationRejectionSchema: z.ZodObject<{
  mutationId: z.ZodString;
  type: z.ZodString;
  payload: z.ZodUnknown;
  code: typeof syncErrorCodeSchema;
  reason: z.ZodString;
  data: z.ZodOptional<z.ZodUnknown>;
}> = z.object({
  mutationId: z.string().min(1),
  type: z.string().min(1),
  payload: z.unknown(),
  code: syncErrorCodeSchema,
  reason: z.string(),
  data: z.unknown().optional(),
});

export type WorkspaceMutationRejection = z.infer<typeof workspaceMutationRejectionSchema>;

export const WorkspaceSyncMutationRejectedError: new (
  rejection: WorkspaceMutationRejection,
) => SyncMutationRejectedError<WorkspaceSyncErrorCode> = SyncMutationRejectedError;
export type WorkspaceSyncMutationRejectedError = SyncMutationRejectedError<WorkspaceSyncErrorCode>;

export const workspacePermanentRejectionCodes: ReadonlySet<WorkspaceSyncErrorCode> =
  new Set<WorkspaceSyncErrorCode>([
    WORKSPACE_SYNC_ERROR_CODES.forbidden,
    WORKSPACE_SYNC_ERROR_CODES.guestReadOnly,
    WORKSPACE_SYNC_ERROR_CODES.notFound,
    WORKSPACE_SYNC_ERROR_CODES.invalidMutation,
    WORKSPACE_SYNC_ERROR_CODES.conflict,
  ]);

export function classifyWorkspaceMutationRejection(
  error: unknown,
  input: WorkspaceMutateInput,
): WorkspaceMutationRejection | null {
  return classifySyncMutationRejection(workspacePermanentRejectionCodes, error, input);
}
