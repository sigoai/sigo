import { z } from "zod";

import {
  CONNECTION_GRANT_LEVELS,
  CONNECTION_STATUSES,
  CONNECTOR_EFFECT_CLASSES,
  CONNECTION_KINDS,
  CONNECTOR_SIGN_IN_METHODS,
  MCP_DRIFT_KINDS,
  type AddedServerLimit,
  type ConnectionGrant,
  type ConnectionGrantLevel,
  type ConnectionStatus,
  type ConnectionView,
  type ConnectorEffectClass,
  type ConnectionKind,
  type ConnectorCatalogEntry,
  type ConnectServicesSettingDetails,
  type McpFrozenManifest,
  type McpFrozenTool,
  type McpManifestDiff,
  type McpToolDriftItem,
} from "./types.ts";

export const idPattern: RegExp = /^[A-Za-z0-9._-]{1,128}$/;

export const connectorIdSchema: z.ZodType<string> = z.string().regex(idPattern);
export const connectionKindSchema: z.ZodType<ConnectionKind> = z.enum(CONNECTION_KINDS);
export const connectionStatusSchema: z.ZodType<ConnectionStatus> = z.enum(CONNECTION_STATUSES);
export const connectionGrantLevelSchema: z.ZodType<ConnectionGrantLevel> =
  z.enum(CONNECTION_GRANT_LEVELS);
export const connectorEffectClassSchema: z.ZodType<ConnectorEffectClass> =
  z.enum(CONNECTOR_EFFECT_CLASSES);

export const connectorCatalogEntrySchema: z.ZodType<ConnectorCatalogEntry> = z.object({
  id: connectorIdSchema,
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(300),
  category: z.string().min(1).max(40),
  mark: z.string().min(1).max(40),
  serverUrl: z.string().url(),
  // A way to sign in that a newer Host daemon adds is left out, so the entry stays usable.
  signIn: z
    .array(z.string())
    .transform((methods) =>
      CONNECTOR_SIGN_IN_METHODS.filter((method) => methods.includes(method)).toSorted(
        (a, b) => methods.indexOf(a) - methods.indexOf(b),
      ),
    ),
  ownWriteTools: z.array(z.string().min(1).max(160)),
  accessUrl: z
    .url({ protocol: /^https?$/ })
    .max(1024)
    .optional(),
});

export const mcpFrozenToolSchema: z.ZodType<McpFrozenTool> = z.object({
  name: z.string().min(1).max(160),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  schemaHash: z.string().min(16).max(128),
  effect: connectorEffectClassSchema,
  enabled: z.boolean(),
  drifted: z.boolean(),
  // A kind that a newer Host daemon adds counts as none, so the rest of the manifest stays readable.
  driftKind: z.enum(MCP_DRIFT_KINDS).optional().catch(undefined),
  driftSummary: z.string().max(400).optional(),
  liveDescription: z.string().optional(),
  liveInputSchema: z.record(z.string(), z.unknown()).optional(),
  liveSchemaHash: z.string().min(16).max(128).optional(),
  liveEffect: connectorEffectClassSchema.optional(),
});

export const mcpFrozenManifestSchema: z.ZodType<McpFrozenManifest> = z.object({
  connectionId: z.string().regex(idPattern),
  serverUrl: z.string().url(),
  serverName: z.string().min(1).max(120),
  approvedAt: z.number().int(),
  approvedBy: z.string().max(120),
  manifestHash: z.string().min(16).max(128),
  lastCheckedAt: z.number().int(),
  hasDrift: z.boolean(),
  tools: z.array(mcpFrozenToolSchema),
  liveManifestHash: z.string().min(16).max(128).optional(),
});

export const mcpToolDriftItemSchema: z.ZodType<McpToolDriftItem> = z.object({
  toolName: z.string().min(1).max(160),
  kind: z.enum(["added", "removed", "description_changed", "schema_changed"]),
  frozenDescription: z.string().optional(),
  liveDescription: z.string().optional(),
  frozenSchemaHash: z.string().max(128).optional(),
  liveSchemaHash: z.string().max(128).optional(),
  frozenEffect: connectorEffectClassSchema.optional(),
  liveEffect: connectorEffectClassSchema.optional(),
});

export const mcpManifestDiffSchema: z.ZodType<McpManifestDiff> = z.object({
  hasDrift: z.boolean(),
  items: z.array(mcpToolDriftItemSchema),
});

export const connectionViewSchema: z.ZodType<ConnectionView> = z.object({
  id: z.string().regex(idPattern),
  environmentId: z.string().min(1).max(128),
  connectorId: z.string().min(1).max(128),
  kind: connectionKindSchema,
  displayName: z.string().min(1).max(320),
  externalAccountId: z.string().max(1024),
  externalAccountLabel: z.string().max(1024),
  scopes: z.array(z.string().max(120)),
  status: connectionStatusSchema,
  lastError: z.string().max(400).optional(),
  authorizedAt: z.number().int().optional(),
  updatedAt: z.number().int(),
  serverUrl: z.string().url().optional(),
  mcpManifest: mcpFrozenManifestSchema.optional(),
});

export const connectionGrantSchema: z.ZodType<ConnectionGrant> = z.object({
  botId: z.string().regex(idPattern),
  connectionId: z.string().regex(idPattern),
  level: connectionGrantLevelSchema,
  updatedAt: z.number().int(),
});

export const addedServerLimitSchema: z.ZodType<AddedServerLimit> = z.object({
  plan: z.string().min(1).max(40),
  servers: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
});

export const connectServicesSettingDetailsSchema: z.ZodType<ConnectServicesSettingDetails> =
  z.object({
    connectorIds: z.array(connectorIdSchema).min(1).max(8),
    preset: z.string().max(64).optional(),
    requestedBy: z.enum(["onboarding", "conversation"]).optional(),
  });
