import { z } from "zod";

import { directoryFreshnessSchema, localCoreStatusSchema } from "./environment-stream-status.ts";
import { referencePart } from "./projected-terminal-reference.ts";
import { projectedTerminalSchema } from "./projected-terminal.ts";

/** Machine target summary in the projection (matches `coreMachineSchema` in `@sigo/terminals/contract`). */
export const projectedMachineSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  state: z.ZodString;
  rawState: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  since: z.ZodNullable<z.ZodNumber>;
  why: z.ZodNullable<z.ZodString>;
  host: z.ZodNullable<z.ZodString>;
  version: z.ZodNullable<z.ZodString>;
  generation: z.ZodOptional<z.ZodNumber>;
  lastSyncedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  expectedId: z.ZodOptional<z.ZodString>;
  actualId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: referencePart,
  name: z.string().min(1).max(256),
  state: z.string().min(1).max(32),
  rawState: z.string().min(1).max(32).nullable().optional(),
  since: z.number().int().nonnegative().nullable(),
  why: z.string().max(4096).nullable(),
  host: z.string().max(256).nullable(),
  version: z.string().max(64).nullable(),
  generation: z.number().int().nonnegative().optional(),
  lastSyncedAt: z.number().int().nonnegative().nullable().optional(),
  expectedId: referencePart.optional(),
  actualId: referencePart.optional(),
});
export type ProjectedMachine = z.infer<typeof projectedMachineSchema>;

/** Single core directory in the projection (local core or `hc machine` target). */
export const projectedCoreDirectorySchema: z.ZodObject<{
  coreId: z.ZodString;
  name: z.ZodDefault<z.ZodString>;
  machine: z.ZodOptional<typeof projectedMachineSchema>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
  terminals: z.ZodArray<typeof projectedTerminalSchema>;
}> = z.object({
  coreId: referencePart,
  name: z.string().max(256).default(""),
  machine: projectedMachineSchema.optional(),
  freshness: directoryFreshnessSchema.optional(),
  terminals: z.array(projectedTerminalSchema),
});
export type ProjectedCoreDirectory = z.infer<typeof projectedCoreDirectorySchema>;

/** Full environment directory in the projection (field-for-field aligned with `TerminalDirectory`). */
export const environmentDirectorySchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodDefault<z.ZodString>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
  coreStatus: z.ZodOptional<typeof localCoreStatusSchema>;
  cores: z.ZodArray<typeof projectedCoreDirectorySchema>;
}> = z.object({
  environmentId: referencePart,
  name: z.string().max(64).default(""),
  freshness: directoryFreshnessSchema.optional(),
  coreStatus: localCoreStatusSchema.optional(),
  cores: z.array(projectedCoreDirectorySchema),
});
export type EnvironmentDirectory = z.infer<typeof environmentDirectorySchema>;
