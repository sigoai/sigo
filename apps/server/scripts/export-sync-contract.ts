// Exports the Workspace sync contract to JSON Schema for `pnpm check:sync-contract` (ADR-0090).
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  WORKSPACE_SYNC_MISMATCH_CLOSE_CODE,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceMutateInputSchema,
  workspaceMutateOutputSchema,
  workspacePullInputSchema,
  workspacePullOutputSchema,
  workspaceSyncEventSchema,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { WORKSPACE_SYNC_CONTRACT_PARTS } from "../src/workspace-sync-contract.ts";

type JsonSchema = Record<string, unknown>;

interface OperationContract {
  /** Present only for a mutation that a Guest may send. */
  readonly minimumRole?: "guest";
  readonly input: JsonSchema;
  readonly attribution?: JsonSchema;
  readonly result: JsonSchema;
}

export interface ExportedSyncContract {
  readonly version: number;
  readonly events: Record<string, JsonSchema>;
  readonly collections: Record<string, JsonSchema>;
  readonly queries: Record<string, JsonSchema>;
  readonly mutations: Record<string, OperationContract>;
  readonly rpc: Record<string, OperationContract>;
}

/** The wire shape is what a reader accepts, so defaults and transforms use the schema's input side. */
function toJsonSchema(schema: z.ZodType): JsonSchema {
  const { $schema: _dialect, ...shape } = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  });
  return shape;
}

export function exportWorkspaceSyncContract(): {
  readonly contract: ExportedSyncContract;
  /** The oldest version that the Service serves. */
  readonly oldest: number;
  readonly handshake: {
    readonly protocol: string;
    readonly header: string;
    readonly closeCode: number;
  };
} {
  const collections: Record<string, JsonSchema> = {};
  const queries: Record<string, JsonSchema> = {};
  const mutations: Record<string, OperationContract> = {};
  for (const part of WORKSPACE_SYNC_CONTRACT_PARTS) {
    for (const [name, row] of Object.entries(part.collections)) {
      if (collections[name]) throw new Error(`Duplicate sync collection: ${name}`);
      collections[name] = toJsonSchema(row);
    }
    for (const [type, result] of Object.entries(part.queries ?? {})) {
      if (queries[type]) throw new Error(`Duplicate sync query: ${type}`);
      queries[type] = toJsonSchema(result);
    }
    for (const [type, mutation] of Object.entries(part.mutations)) {
      const { input, attribution, result, minimumRole } = mutation;
      if (mutations[type]) throw new Error(`Duplicate sync mutation: ${type}`);
      mutations[type] = {
        ...(minimumRole === "guest" && { minimumRole }),
        input: toJsonSchema(input),
        ...(attribution && { attribution: toJsonSchema(attribution) }),
        result: toJsonSchema(result),
      };
    }
  }
  return {
    oldest: WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION,
    handshake: {
      protocol: WORKSPACE_SYNC_PROTOCOL,
      header: WORKSPACE_SYNC_CONTRACT_HEADER,
      closeCode: WORKSPACE_SYNC_MISMATCH_CLOSE_CODE,
    },
    contract: {
      version: WORKSPACE_SYNC_CONTRACT_VERSION,
      events: Object.fromEntries(
        workspaceSyncEventSchema.options.map((event) => [
          event.shape.type.value,
          toJsonSchema(event),
        ]),
      ),
      collections,
      queries,
      mutations,
      rpc: {
        pull: {
          input: toJsonSchema(workspacePullInputSchema),
          result: toJsonSchema(workspacePullOutputSchema),
        },
        mutate: {
          input: toJsonSchema(workspaceMutateInputSchema),
          result: toJsonSchema(workspaceMutateOutputSchema),
        },
      },
    },
  };
}
