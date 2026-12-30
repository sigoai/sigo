import type { z } from "zod";

import type { WorkspaceRole } from "./foundation.ts";

/**
 * The lowest role that may send a mutation (ADR-0112). `owner` is not one: what only an Owner may do
 * depends on the row, so the handler decides it from `actorRole`.
 */
export type WorkspaceMutationMinimumRole = Exclude<WorkspaceRole, "owner">;

/** Input and result shapes of one Workspace mutation type. */
export interface WorkspaceSyncMutationContract {
  /** `member` when absent. Clients read it too, to know what a Guest may send. */
  readonly minimumRole?: WorkspaceMutationMinimumRole | undefined;
  readonly input: z.ZodType;
  /** Optional fields accepted beside `input` and removed before it is validated. */
  readonly attribution?: z.ZodType | undefined;
  readonly result: z.ZodType;
}

/** The sync shapes one content context contributes to the Workspace sync contract (ADR-0090). */
export interface WorkspaceSyncContractPart {
  /** Row schema of each synced collection, keyed by collection name. */
  readonly collections: Readonly<Record<string, z.ZodType>>;
  /** Exported query results keyed by query type (ADR-0125). */
  readonly queries?: Readonly<Record<string, z.ZodType>>;
  /** Mutation shapes keyed by mutation type. */
  readonly mutations: Readonly<Record<string, WorkspaceSyncMutationContract>>;
}
