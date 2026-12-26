import { z } from "zod";

import {
  CONNECTION_GRANT_LEVELS,
  CONNECTION_STATUSES,
  CONNECTOR_EFFECT_CLASSES,
  CONNECTOR_KINDS,
  FIRST_PARTY_CONNECTOR_IDS,
  MCP_DRIFT_KINDS,
  type ConnectionGrant,
  type ConnectionGrantLevel,
  type ConnectionStatus,
  type ConnectionView,
  type ConnectorEffectClass,
  type ConnectorKind,
  type ConnectorManifest,
  type ConnectorToolManifest,
  type ConnectServicesSettingDetails,
  type FirstPartyConnectorId,
  type McpFrozenManifest,
  type McpFrozenTool,
  type McpManifestDiff,
  type McpToolDriftItem,
} from "./types.ts";

export const idPattern: RegExp = /^[A-Za-z0-9._-]{1,128}$/;

export const firstPartyConnectorIdSchema: z.ZodType<FirstPartyConnectorId> =
  z.enum(FIRST_PARTY_CONNECTOR_IDS);
export const connectorKindSchema: z.ZodType<ConnectorKind> = z.enum(CONNECTOR_KINDS);
export const connectionStatusSchema: z.ZodType<ConnectionStatus> = z.enum(CONNECTION_STATUSES);
export const connectionGrantLevelSchema: z.ZodType<ConnectionGrantLevel> =
  z.enum(CONNECTION_GRANT_LEVELS);
export const connectorEffectClassSchema: z.ZodType<ConnectorEffectClass> =
  z.enum(CONNECTOR_EFFECT_CLASSES);

export const connectorToolManifestSchema: z.ZodType<ConnectorToolManifest> = z.object({
  name: z.string().min(1).max(128),
  title: z.string().min(1).max(160),
  description: z.string().min(1).max(1000),
  effect: connectorEffectClassSchema,
  providerAction: z.string().min(1).max(128),
  inputSchema: z.record(z.string(), z.unknown()),
});

export const connectorManifestSchema: z.ZodType<ConnectorManifest> = z.object({
  id: firstPartyConnectorIdSchema,
  name: z.string().min(1).max(80),
  shortCode: z.string().min(1).max(4),
  summary: z.string().min(1).max(300),
  kind: z.literal("first_party"),
  supportsOAuth: z.boolean(),
  supportsToken: z.boolean(),
  defaultApiBaseUrl: z.string().url(),
  oauthAuthorizeUrl: z.string().url(),
  oauthTokenUrl: z.string().url(),
  defaultScopes: z.array(z.string().min(1).max(120)),
  tools: z.array(connectorToolManifestSchema),
});

export const mcpFrozenToolSchema: z.ZodType<McpFrozenTool> = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(4000),
  inputSchema: z.record(z.string(), z.unknown()),
  schemaHash: z.string().min(16).max(128),
  effect: connectorEffectClassSchema,
  enabled: z.boolean(),
  drifted: z.boolean(),
  // A kind that a newer Host daemon adds counts as none, so the rest of the manifest stays readable.
  driftKind: z.enum(MCP_DRIFT_KINDS).optional().catch(undefined),
  driftSummary: z.string().max(400).optional(),
  liveDescription: z.string().max(4000).optional(),
  liveInputSchema: z.record(z.string(), z.unknown()).optional(),
  liveSchemaHash: z.string().min(16).max(128).optional(),
  liveEffect: connectorEffectClassSchema.optional(),
});

export const mcpFrozenManifestSchema: z.ZodType<McpFrozenManifest> = z.object({
  connectionId: z.string().regex(idPattern),
  serverUrl: z.string().url(),
  serverName: z.string().min(1).max(120),
  approvedAt: z.number().int(),
  approvedBy: z.string().min(1).max(120),
  manifestHash: z.string().min(16).max(128),
  lastCheckedAt: z.number().int(),
  hasDrift: z.boolean(),
  tools: z.array(mcpFrozenToolSchema),
  liveManifestHash: z.string().min(16).max(128).optional(),
});

export const mcpToolDriftItemSchema: z.ZodType<McpToolDriftItem> = z.object({
  toolName: z.string().min(1).max(160),
  kind: z.enum(["added", "removed", "description_changed", "schema_changed", "effect_changed"]),
  frozenDescription: z.string().max(4000).optional(),
  liveDescription: z.string().max(4000).optional(),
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
  kind: connectorKindSchema,
  displayName: z.string().min(1).max(160),
  externalAccountId: z.string().min(1).max(256),
  externalAccountLabel: z.string().min(1).max(256),
  apiBaseUrl: z.string().url(),
  scopes: z.array(z.string().max(120)),
  status: connectionStatusSchema,
  lastError: z.string().max(400).optional(),
  authorizedAt: z.number().int().optional(),
  updatedAt: z.number().int(),
  mcpServerUrl: z.string().url().optional(),
  mcpManifest: mcpFrozenManifestSchema.optional(),
});

export const connectionGrantSchema: z.ZodType<ConnectionGrant> = z.object({
  botId: z.string().regex(idPattern),
  connectionId: z.string().regex(idPattern),
  level: connectionGrantLevelSchema,
  ownWriteAuto: z.boolean(),
  updatedAt: z.number().int(),
});

export const connectServicesSettingDetailsSchema: z.ZodType<ConnectServicesSettingDetails> =
  z.object({
    connectorIds: z.array(firstPartyConnectorIdSchema).min(1).max(8),
    preset: z.string().max(64).optional(),
    requestedBy: z.enum(["onboarding", "conversation"]).optional(),
  });
