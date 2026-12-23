import type { z } from "zod";

/** Input and result shapes of one Workspace mutation type. */
export interface WorkspaceSyncMutationContract {
  readonly input: z.ZodType;
  /** Optional fields accepted beside `input` and removed before it is validated. */
  readonly attribution?: z.ZodType | undefined;
  readonly result: z.ZodType;
}

/** The sync shapes one content context contributes to the Workspace sync contract (ADR-0090). */
export interface WorkspaceSyncContractPart {
  /** Row schema of each synced collection, keyed by collection name. */
  readonly collections: Readonly<Record<string, z.ZodType>>;
  /** Mutation shapes keyed by mutation type. */
  readonly mutations: Readonly<Record<string, WorkspaceSyncMutationContract>>;
}
