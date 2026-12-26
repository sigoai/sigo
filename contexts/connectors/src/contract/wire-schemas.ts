import { z } from "zod";

import {
  connectionGrantLevelSchema,
  connectionGrantSchema,
  connectionViewSchema,
  connectorEffectClassSchema,
  connectorCatalogEntrySchema,
  connectorIdSchema,
  idPattern,
  mcpFrozenManifestSchema,
  mcpManifestDiffSchema,
} from "./base-schemas.ts";
import type {
  ConnectionGrant,
  ConnectionGrantLevel,
  ConnectionView,
  ConnectorCatalogEntry,
  ConnectorEffectClass,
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
  readonly catalog: readonly ConnectorCatalogEntry[];
  readonly connections: readonly ConnectionView[];
  readonly grants: readonly ConnectionGrant[];
}
export const listConnectorsResponseSchema: z.ZodType<ListConnectorsResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  catalog: z.array(connectorCatalogEntrySchema),
  connections: z.array(connectionViewSchema),
  grants: z.array(connectionGrantSchema),
});

export interface StartConnectorOAuthRequest {
  readonly connectorId: string;
  readonly botId?: string | undefined;
  readonly returnTo: string;
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  /** The connection to sign in again. Absent, the sign-in makes a new one. */
  readonly reconnectConnectionId?: string | undefined;
}
export const startConnectorOAuthRequestSchema: z.ZodType<StartConnectorOAuthRequest> = z.object({
  connectorId: connectorIdSchema,
  botId: z.string().regex(idPattern).optional(),
  returnTo: z.string().url().max(1024),
  grantLevel: connectionGrantLevelSchema.optional(),
  reconnectConnectionId: z.string().regex(idPattern).optional(),
});

/** Holds the address of the app that started the sign-in, so its length varies. */
const connectorOAuthStateSchema = z.string().min(16).max(2048);

export interface StartConnectorOAuthResponse {
  readonly state: string;
  readonly authorizeUrl: string;
  readonly redirectUri: string;
  readonly expiresAt: number;
}
export const startConnectorOAuthResponseSchema: z.ZodType<StartConnectorOAuthResponse> = z.object({
  state: connectorOAuthStateSchema,
  authorizeUrl: z.string().url(),
  redirectUri: z.string().url(),
  expiresAt: z.number().int(),
});

/** What the browser brought back: a code, or the error that says why there is none. */
export interface CompleteConnectorOAuthRequest {
  readonly state: string;
  readonly code?: string | undefined;
  readonly error?: string | undefined;
  /** The authorization server that answered (RFC 9207), when it says. */
  readonly issuer?: string | undefined;
}
export const completeConnectorOAuthRequestSchema: z.ZodType<CompleteConnectorOAuthRequest> =
  z.object({
    state: connectorOAuthStateSchema,
    code: z.string().min(1).max(4096).optional(),
    error: z.string().min(1).max(256).optional(),
    issuer: z.string().min(1).max(1024).optional(),
  });

export interface CompleteConnectorOAuthResponse {
  readonly connection: ConnectionView;
  readonly grant?: ConnectionGrant | undefined;
}
export const completeConnectorOAuthResponseSchema: z.ZodType<CompleteConnectorOAuthResponse> =
  z.object({
    connection: connectionViewSchema,
    grant: connectionGrantSchema.optional(),
  });

export interface StartConnectorDeviceSignInRequest {
  readonly connectorId: string;
  readonly botId?: string | undefined;
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  /** The connection to sign in again. Absent, the sign-in makes a new one. */
  readonly reconnectConnectionId?: string | undefined;
}
export const startConnectorDeviceSignInRequestSchema: z.ZodType<StartConnectorDeviceSignInRequest> =
  z.object({
    connectorId: connectorIdSchema,
    botId: z.string().regex(idPattern).optional(),
    grantLevel: connectionGrantLevelSchema.optional(),
    reconnectConnectionId: z.string().regex(idPattern).optional(),
  });

/** A code that the owner enters on a page of the service (RFC 8628). */
export interface StartConnectorDeviceSignInResponse {
  readonly signInId: string;
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly expiresAt: number;
  /** When to poll first. */
  readonly retryAfterMs: number;
}
export const startConnectorDeviceSignInResponseSchema: z.ZodType<StartConnectorDeviceSignInResponse> =
  z.object({
    signInId: z.string().regex(idPattern),
    userCode: z.string().min(1).max(64),
    verificationUrl: z.url({ protocol: /^https?$/ }).max(1024),
    expiresAt: z.number().int(),
    retryAfterMs: z.number().int().nonnegative(),
  });

export interface PollConnectorDeviceSignInRequest {
  readonly signInId: string;
}
export const pollConnectorDeviceSignInRequestSchema: z.ZodType<PollConnectorDeviceSignInRequest> =
  z.object({ signInId: z.string().regex(idPattern) });

export type PollConnectorDeviceSignInResponse =
  | { readonly status: "waiting"; readonly retryAfterMs: number }
  | {
      readonly status: "done";
      readonly connection: ConnectionView;
      readonly grant?: ConnectionGrant | undefined;
      /** Set while the owner has not chosen what Sigo may see. Poll again after so long. */
      readonly chooseAccessRetryAfterMs?: number | undefined;
    };
export const pollConnectorDeviceSignInResponseSchema: z.ZodType<PollConnectorDeviceSignInResponse> =
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("waiting"), retryAfterMs: z.number().int().nonnegative() }),
    z.object({
      status: z.literal("done"),
      connection: connectionViewSchema,
      grant: connectionGrantSchema.optional(),
      chooseAccessRetryAfterMs: z.number().int().nonnegative().optional(),
    }),
  ]);

export interface ConnectConnectorTokenRequest {
  readonly connectorId: string;
  readonly token: string;
  readonly botId?: string | undefined;
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  /** The connection to sign in again. Absent, the token makes a new one. */
  readonly reconnectConnectionId?: string | undefined;
}
export const connectConnectorTokenRequestSchema: z.ZodType<ConnectConnectorTokenRequest> = z.object(
  {
    connectorId: connectorIdSchema,
    token: z.string().trim().min(1).max(4096),
    botId: z.string().regex(idPattern).optional(),
    grantLevel: connectionGrantLevelSchema.optional(),
    reconnectConnectionId: z.string().regex(idPattern).optional(),
  },
);

export interface ConnectConnectorTokenResponse {
  readonly connection: ConnectionView;
  readonly grant?: ConnectionGrant | undefined;
}
export const connectConnectorTokenResponseSchema: z.ZodType<ConnectConnectorTokenResponse> =
  z.object({
    connection: connectionViewSchema,
    grant: connectionGrantSchema.optional(),
  });

export interface DisconnectConnectorRequest {
  readonly connectionId: string;
}
export const disconnectConnectorRequestSchema: z.ZodType<DisconnectConnectorRequest> = z.object({
  connectionId: z.string().regex(idPattern),
});

/** What the owner can do at the service when it did not confirm the end of a sign-in. */
export interface ManualRevocation {
  readonly message: string;
  /** The page of the service that lists its sign-ins, when Sigo knows it. */
  readonly url?: string | undefined;
}

/** The connection is gone, with its credential and every grant. */
export interface DisconnectConnectorResponse {
  readonly connectionId: string;
  /** What the Bots that used it could do. */
  readonly endedGrants: readonly ConnectionGrant[];
  /** Set when the service may still take the old sign-in. */
  readonly manualRevocation?: ManualRevocation | undefined;
}
export const disconnectConnectorResponseSchema: z.ZodType<DisconnectConnectorResponse> = z.object({
  connectionId: z.string().regex(idPattern),
  endedGrants: z.array(connectionGrantSchema),
  manualRevocation: z
    .object({ message: z.string().min(1), url: z.string().url().optional() })
    .optional(),
});

export interface SetConnectionGrantRequest {
  readonly botId: string;
  readonly connectionId: string;
  readonly level: ConnectionGrantLevel;
}
export const setConnectionGrantRequestSchema: z.ZodType<SetConnectionGrantRequest> = z.object({
  botId: z.string().regex(idPattern),
  connectionId: z.string().regex(idPattern),
  level: connectionGrantLevelSchema,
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
}
export const saveMcpServerRequestSchema: z.ZodType<SaveMcpServerRequest> = z.object({
  serverUrl: z.string().url().max(1024),
  serverName: z.string().trim().min(1).max(120),
  bearerToken: z.string().trim().min(1).max(4096).optional(),
  expectedManifestHash: z.string().min(16).max(128),
  botId: z.string().regex(idPattern).optional(),
  grantLevel: connectionGrantLevelSchema.optional(),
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
