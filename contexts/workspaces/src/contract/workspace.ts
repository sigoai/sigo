import { z } from "zod";

import { workspaceColorSchema } from "../domain/workspace-color.ts";
import {
  WORKSPACE_RESTORE_WINDOW_MS,
  workspaceIdSchema,
  workspaceKeySchema,
  workspaceRoleSchema,
} from "./foundation.ts";
import { workspaceAddressSchema, workspaceAddressValueSchema } from "./workspace-address.ts";

// Workspace identity and lifecycle: the Workspace as the requesting Account sees it, its editable
// fields, and deleted Workspaces inside the restore window.

/** Workspace name: 1-64 characters after trimming surrounding whitespace. */
export const workspaceNameSchema: z.ZodString = z.string().trim().min(1).max(64);

/**
 * Workspace as seen by the requesting Account; timestamps are epoch milliseconds. `canInvite` is true when this Account may
 * invite people: always for the Owner, for Members while `Members can invite` is on, never for Guests.
 */
export const workspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  address: z.ZodString;
  formerAddresses: z.ZodArray<z.ZodString>;
  key: z.ZodString;
  color: typeof workspaceColorSchema;
  version: z.ZodNumber;
  role: typeof workspaceRoleSchema;
  memberCount: z.ZodNumber;
  membersCanInvite: z.ZodBoolean;
  canInvite: z.ZodBoolean;
  createdAt: z.ZodNumber;
  updatedAt: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  address: workspaceAddressValueSchema,
  formerAddresses: z.array(workspaceAddressValueSchema),
  key: z.string(),
  color: workspaceColorSchema,
  version: z.number().int(),
  role: workspaceRoleSchema,
  memberCount: z.number().int(),
  membersCanInvite: z.boolean(),
  canInvite: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const addressInputSchema: z.ZodObject<{
  address: z.ZodString;
  id: z.ZodOptional<z.ZodString>;
}> = z.object({ address: workspaceAddressSchema, id: workspaceIdSchema.optional() });
export const addressAvailabilitySchema: z.ZodObject<{
  available: z.ZodBoolean;
  suggestion: z.ZodString;
}> = z.object({ available: z.boolean(), suggestion: workspaceAddressSchema });
export const resolveAddressInputSchema: z.ZodObject<{ address: z.ZodString }> = z.object({
  address: workspaceAddressValueSchema,
});
export const resolvedAddressSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ kind: z.ZodLiteral<"member">; workspace: typeof workspaceSchema }>,
    z.ZodObject<{ kind: z.ZodLiteral<"request">; workspaceId: z.ZodString }>,
    z.ZodObject<{ kind: z.ZodLiteral<"missing"> }>,
  ]
> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("member"), workspace: workspaceSchema }),
  z.object({ kind: z.literal("request"), workspaceId: workspaceIdSchema }),
  z.object({ kind: z.literal("missing") }),
]);
export type ResolvedAddress = z.infer<typeof resolvedAddressSchema>;

/** A client from before Workspace addresses, such as Desktop 0.1.43, sends none. The Service then makes one. */
export const createWorkspaceInputSchema: z.ZodObject<{
  name: z.ZodString;
  address: z.ZodOptional<z.ZodString>;
  key: z.ZodString;
  color: typeof workspaceColorSchema;
}> = z.object({
  name: workspaceNameSchema,
  address: workspaceAddressSchema.optional(),
  key: workspaceKeySchema,
  color: workspaceColorSchema,
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInputSchema>;

export const getWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

/**
 * Partial update of a Workspace's editable fields, guarded by the version the client last saw (ADR-0045). Omitted fields
 * keep their value; an update that names none of `name`, `address`, `key`, `color`, and `membersCanInvite` is rejected as invalid input.
 */
export const updateWorkspaceInputSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodOptional<z.ZodString>;
  address: z.ZodOptional<z.ZodString>;
  key: z.ZodOptional<z.ZodString>;
  color: z.ZodOptional<typeof workspaceColorSchema>;
  membersCanInvite: z.ZodOptional<z.ZodBoolean>;
  version: z.ZodNumber;
}> = z
  .object({
    id: workspaceIdSchema,
    name: workspaceNameSchema.optional(),
    address: workspaceAddressSchema.optional(),
    key: workspaceKeySchema.optional(),
    color: workspaceColorSchema.optional(),
    membersCanInvite: z.boolean().optional(),
    version: z.number().int().min(1),
  })
  .refine(
    ({ name, address, key, color, membersCanInvite }) =>
      address !== undefined ||
      name !== undefined ||
      key !== undefined ||
      color !== undefined ||
      membersCanInvite !== undefined,
    { message: "An update must change name, address, key, color, or membersCanInvite" },
  );
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceInputSchema>;

export const workspaceListSchema: z.ZodArray<typeof workspaceSchema> = z.array(workspaceSchema);

/** Deletes a Workspace at the version the client last saw; sent as the JSON body of `DELETE /workspaces/{id}`. */
export const deleteWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString; version: z.ZodNumber }> =
  z.object({ id: workspaceIdSchema, version: z.number().int().min(1) });
export type DeleteWorkspaceInput = z.infer<typeof deleteWorkspaceInputSchema>;

export const restoreWorkspaceInputSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: workspaceIdSchema,
});

/**
 * A Workspace its Owner deleted and can still restore; `restoreUntil` is `deletedAt` plus the restore window, after which
 * the purge removes it. Only the Owner ever sees this shape.
 */
export const deletedWorkspaceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  key: z.ZodString;
  color: typeof workspaceColorSchema;
  memberCount: z.ZodNumber;
  deletedAt: z.ZodNumber;
  restoreUntil: z.ZodNumber;
}> = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  key: z.string(),
  color: workspaceColorSchema,
  memberCount: z.number().int(),
  deletedAt: z.number().int(),
  restoreUntil: z.number().int(),
});
export type DeletedWorkspace = z.infer<typeof deletedWorkspaceSchema>;

export const deletedWorkspaceListSchema: z.ZodArray<typeof deletedWorkspaceSchema> =
  z.array(deletedWorkspaceSchema);

/** Epoch milliseconds until which a Workspace deleted at `deletedAt` can be restored. */
export function workspaceRestoreUntil(deletedAt: number): number {
  return deletedAt + WORKSPACE_RESTORE_WINDOW_MS;
}
