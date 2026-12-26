import { z } from "zod";

import {
  connectionGrantLevelSchema,
  connectionGrantSchema,
  connectionViewSchema,
  connectorEffectClassSchema,
  connectorManifestSchema,
  firstPartyConnectorIdSchema,
  idPattern,
  mcpFrozenManifestSchema,
  mcpManifestDiffSchema,
} from "./base-schemas.ts";
import type {
  ConnectionGrant,
  ConnectionGrantLevel,
  ConnectionView,
  ConnectorEffectClass,
  ConnectorManifest,
  FirstPartyConnectorId,
  McpFrozenManifest,
  McpManifestDiff,
} from "./types.ts";

// ---- Request & Response Wire Schemas ----

export interface ListConnectorsRequest {
  readonly botId?: string | undefined;
}
export const listConnectorsRequestSchema: z.ZodType<ListConnectorsRequest> = z.object({
  botId: z.string().regex(idPattern).optional(),
});

export interface ListConnectorsResponse {
  readonly environmentId: string;
  readonly catalog: readonly ConnectorManifest[];
  readonly connections: readonly ConnectionView[];
  readonly grants: readonly ConnectionGrant[];
}
export const listConnectorsResponseSchema: z.ZodType<ListConnectorsResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  catalog: z.array(connectorManifestSchema),
  connections: z.array(connectionViewSchema),
  grants: z.array(connectionGrantSchema),
});

export interface StartConnectorOAuthRequest {
  readonly connectorId: FirstPartyConnectorId;
  readonly botId?: string | undefined;
  readonly returnTo: string;
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto?: boolean | undefined;
  readonly clientId?: string | undefined;
  readonly scopes?: readonly string[] | undefined;
  readonly relayOrigin?: string | undefined;
  readonly authorizeUrlOverride?: string | undefined;
  readonly tokenUrlOverride?: string | undefined;
  readonly apiBaseUrlOverride?: string | undefined;
}
export const startConnectorOAuthRequestSchema: z.ZodType<StartConnectorOAuthRequest> = z.object({
  connectorId: firstPartyConnectorIdSchema,
  botId: z.string().regex(idPattern).optional(),
  returnTo: z.string().url().max(1024),
  grantLevel: connectionGrantLevelSchema.optional(),
  ownWriteAuto: z.boolean().optional(),
  clientId: z.string().min(1).max(256).optional(),
  scopes: z.array(z.string().min(1).max(120)).max(32).optional(),
  relayOrigin: z.string().url().max(512).optional(),
  authorizeUrlOverride: z.string().url().max(512).optional(),
  tokenUrlOverride: z.string().url().max(512).optional(),
  apiBaseUrlOverride: z.string().url().max(512).optional(),
});

export interface StartConnectorOAuthResponse {
  readonly state: string;
  readonly authorizeUrl: string;
  readonly redirectUri: string;
  readonly expiresAt: number;
}
export const startConnectorOAuthResponseSchema: z.ZodType<StartConnectorOAuthResponse> = z.object({
  state: z.string().min(16).max(256),
  authorizeUrl: z.string().url(),
  redirectUri: z.string().url(),
  expiresAt: z.number().int(),
});

export interface CompleteConnectorOAuthRequest {
  readonly state: string;
  readonly code: string;
}
export const completeConnectorOAuthRequestSchema: z.ZodType<CompleteConnectorOAuthRequest> =
  z.object({
    state: z.string().min(16).max(256),
    code: z.string().min(1).max(2048),
  });

export interface CompleteConnectorOAuthResponse {
  readonly connection: ConnectionView;
  readonly grant?: ConnectionGrant | undefined;
  readonly updatedExisting: boolean;
}
export const completeConnectorOAuthResponseSchema: z.ZodType<CompleteConnectorOAuthResponse> =
  z.object({
    connection: connectionViewSchema,
    grant: connectionGrantSchema.optional(),
    updatedExisting: z.boolean(),
  });

export interface ConnectConnectorTokenRequest {
  readonly connectorId: FirstPartyConnectorId;
  readonly token: string;
  readonly botId?: string | undefined;
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto?: boolean | undefined;
  readonly apiBaseUrlOverride?: string | undefined;
  readonly displayName?: string | undefined;
}
export const connectConnectorTokenRequestSchema: z.ZodType<ConnectConnectorTokenRequest> = z.object(
  {
    connectorId: firstPartyConnectorIdSchema,
    token: z.string().trim().min(1).max(4096),
    botId: z.string().regex(idPattern).optional(),
    grantLevel: connectionGrantLevelSchema.optional(),
    ownWriteAuto: z.boolean().optional(),
    apiBaseUrlOverride: z.string().url().max(512).optional(),
    displayName: z.string().trim().min(1).max(160).optional(),
  },
);

export interface ConnectConnectorTokenResponse {
  readonly connection: ConnectionView;
  readonly grant?: ConnectionGrant | undefined;
  readonly updatedExisting: boolean;
}
export const connectConnectorTokenResponseSchema: z.ZodType<ConnectConnectorTokenResponse> =
  z.object({
    connection: connectionViewSchema,
    grant: connectionGrantSchema.optional(),
    updatedExisting: z.boolean(),
  });

export interface DisconnectConnectorRequest {
  readonly connectionId: string;
}
export const disconnectConnectorRequestSchema: z.ZodType<DisconnectConnectorRequest> = z.object({
  connectionId: z.string().regex(idPattern),
});

export interface DisconnectConnectorResponse {
  readonly connection: ConnectionView;
}
export const disconnectConnectorResponseSchema: z.ZodType<DisconnectConnectorResponse> = z.object({
  connection: connectionViewSchema,
});

export interface SetConnectionGrantRequest {
  readonly botId: string;
  readonly connectionId: string;
  readonly level: ConnectionGrantLevel;
  readonly ownWriteAuto?: boolean | undefined;
}
export const setConnectionGrantRequestSchema: z.ZodType<SetConnectionGrantRequest> = z.object({
  botId: z.string().regex(idPattern),
  connectionId: z.string().regex(idPattern),
  level: connectionGrantLevelSchema,
  ownWriteAuto: z.boolean().optional(),
});

export interface SetConnectionGrantResponse {
  readonly grant: ConnectionGrant;
}
export const setConnectionGrantResponseSchema: z.ZodType<SetConnectionGrantResponse> = z.object({
  grant: connectionGrantSchema,
});

export interface InspectMcpServerRequest {
  readonly serverUrl: string;
  readonly bearerToken?: string | undefined;
}
export const inspectMcpServerRequestSchema: z.ZodType<InspectMcpServerRequest> = z.object({
  serverUrl: z.string().url().max(1024),
  bearerToken: z.string().trim().min(1).max(4096).optional(),
});

export interface InspectedMcpTool {
  readonly name: string;
  readonly description: string;
  readonly wrappedDescription: string;
  readonly inputSchema: Record<string, unknown>;
  readonly schemaHash: string;
  readonly effect: ConnectorEffectClass;
}
export const inspectedMcpToolSchema: z.ZodType<InspectedMcpTool> = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(4000),
  wrappedDescription: z.string().max(8000),
  inputSchema: z.record(z.string(), z.unknown()),
  schemaHash: z.string().min(16).max(128),
  effect: connectorEffectClassSchema,
});

export interface InspectMcpServerResponse {
  readonly serverUrl: string;
  readonly serverName: string;
  readonly manifestHash: string;
  readonly tools: readonly InspectedMcpTool[];
}
export const inspectMcpServerResponseSchema: z.ZodType<InspectMcpServerResponse> = z.object({
  serverUrl: z.string().url(),
  serverName: z.string().min(1).max(120),
  manifestHash: z.string().min(16).max(128),
  tools: z.array(inspectedMcpToolSchema),
});

export interface SaveMcpServerRequest {
  readonly serverUrl: string;
  readonly serverName: string;
  readonly bearerToken?: string | undefined;
  readonly expectedManifestHash: string;
  readonly botId?: string | undefined;
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto?: boolean | undefined;
}
export const saveMcpServerRequestSchema: z.ZodType<SaveMcpServerRequest> = z.object({
  serverUrl: z.string().url().max(1024),
  serverName: z.string().trim().min(1).max(120),
  bearerToken: z.string().trim().min(1).max(4096).optional(),
  expectedManifestHash: z.string().min(16).max(128),
  botId: z.string().regex(idPattern).optional(),
  grantLevel: connectionGrantLevelSchema.optional(),
  ownWriteAuto: z.boolean().optional(),
});

export interface SaveMcpServerResponse {
  readonly connection: ConnectionView;
  readonly manifest: McpFrozenManifest;
  readonly grant?: ConnectionGrant | undefined;
}
export const saveMcpServerResponseSchema: z.ZodType<SaveMcpServerResponse> = z.object({
  connection: connectionViewSchema,
  manifest: mcpFrozenManifestSchema,
  grant: connectionGrantSchema.optional(),
});

export interface RefreshMcpServerRequest {
  readonly connectionId: string;
}
export const refreshMcpServerRequestSchema: z.ZodType<RefreshMcpServerRequest> = z.object({
  connectionId: z.string().regex(idPattern),
});

export interface RefreshMcpServerResponse {
  readonly connection: ConnectionView;
  readonly manifest: McpFrozenManifest;
  readonly diff: McpManifestDiff;
}
export const refreshMcpServerResponseSchema: z.ZodType<RefreshMcpServerResponse> = z.object({
  connection: connectionViewSchema,
  manifest: mcpFrozenManifestSchema,
  diff: mcpManifestDiffSchema,
});

export interface ApproveMcpDriftRequest {
  readonly connectionId: string;
  /** `liveManifestHash` of the drift that the owner reviewed. */
  readonly expectedManifestHash: string;
}
export const approveMcpDriftRequestSchema: z.ZodType<ApproveMcpDriftRequest> = z.object({
  connectionId: z.string().regex(idPattern),
  expectedManifestHash: z.string().min(16).max(128),
});

export interface ApproveMcpDriftResponse {
  readonly connection: ConnectionView;
  readonly manifest: McpFrozenManifest;
}
export const approveMcpDriftResponseSchema: z.ZodType<ApproveMcpDriftResponse> = z.object({
  connection: connectionViewSchema,
  manifest: mcpFrozenManifestSchema,
});

export interface RemoveMcpServerRequest {
  readonly connectionId: string;
}
export const removeMcpServerRequestSchema: z.ZodType<RemoveMcpServerRequest> = z.object({
  connectionId: z.string().regex(idPattern),
});

export interface RemoveMcpServerResponse {
  readonly removed: true;
  readonly connectionId: string;
}
export const removeMcpServerResponseSchema: z.ZodType<RemoveMcpServerResponse> = z.object({
  removed: z.literal(true),
  connectionId: z.string().regex(idPattern),
});

export interface ExecuteConnectorToolRequest {
  readonly botId: string;
  readonly connectionId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly tainted?: boolean | undefined;
  readonly guardrailApproved?: boolean | undefined;
}
export const executeConnectorToolRequestSchema: z.ZodType<ExecuteConnectorToolRequest> = z.object({
  botId: z.string().regex(idPattern),
  connectionId: z.string().regex(idPattern),
  toolName: z.string().min(1).max(160),
  args: z.record(z.string(), z.unknown()),
  tainted: z.boolean().optional(),
  guardrailApproved: z.boolean().optional(),
});

export type ExecuteConnectorToolResponse =
  | {
      readonly ok: true;
      readonly text: string;
      readonly tainted: boolean;
      readonly effect: ConnectorEffectClass;
      readonly data?: unknown;
    }
  | {
      readonly ok: false;
      readonly outcome: "denied" | "park_for_decision" | "drift_blocked" | "error";
      readonly code: string;
      readonly message: string;
      readonly decisionCardId?: string | undefined;
      readonly intentHash?: string | undefined;
      readonly diff?: McpManifestDiff | undefined;
    };

export const executeConnectorToolResponseSchema: z.ZodType<ExecuteConnectorToolResponse> =
  z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      text: z.string(),
      tainted: z.boolean(),
      effect: connectorEffectClassSchema,
      data: z.unknown().optional(),
    }),
    z.object({
      ok: z.literal(false),
      outcome: z.enum(["denied", "park_for_decision", "drift_blocked", "error"]),
      code: z.string(),
      message: z.string(),
      decisionCardId: z.string().optional(),
      intentHash: z.string().optional(),
      diff: mcpManifestDiffSchema.optional(),
    }),
  ]);
