import type { SyncOutgoingRow } from "@sigo/sync-store";
import type { z } from "zod";

import type { WorkspaceContentModule } from "./workspace-store-kernel-types.ts";

/**
 * Validates outgoing rows with the schemas clients read them with, so a Service change that breaks
 * the sync contract fails where it is written instead of on every client (ADR-0090).
 */
export function createOutgoingCheck(
  modules: readonly WorkspaceContentModule[],
): (row: SyncOutgoingRow) => void {
  const schemas = new Map<string, z.ZodType>(
    modules.flatMap((module) => Object.entries(module.syncContract?.collections ?? {})),
  );
  return ({ collection, payload }) => {
    const schema = schemas.get(collection);
    if (!schema) {
      throw new Error(`Collection "${collection}" is missing from the Workspace sync contract.`);
    }
    const parsed = schema.safeParse(payload);
    if (parsed.success) return;
    throw new Error(`Outgoing "${collection}" row breaks the Workspace sync contract.`, {
      cause: parsed.error,
    });
  };
}
