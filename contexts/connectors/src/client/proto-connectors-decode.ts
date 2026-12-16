import type {
  ApproveMcpDriftResponse as ProtoApproveMcpDriftResponse,
  CompleteConnectorOAuthResponse as ProtoCompleteConnectorOAuthResponse,
  ConnectConnectorTokenResponse as ProtoConnectConnectorTokenResponse,
  ConnectionGrant as ProtoConnectionGrant,
  ConnectionView as ProtoConnectionView,
  ConnectorManifest as ProtoConnectorManifest,
  DisconnectConnectorResponse as ProtoDisconnectConnectorResponse,
  ExecuteConnectorToolResponse as ProtoExecuteConnectorToolResponse,
  InspectMcpServerResponse as ProtoInspectMcpServerResponse,
  ListConnectorsResponse as ProtoListConnectorsResponse,
  McpFrozenManifest as ProtoMcpFrozenManifest,
  McpManifestDiff as ProtoMcpManifestDiff,
  RefreshMcpServerResponse as ProtoRefreshMcpServerResponse,
  RemoveMcpServerResponse as ProtoRemoveMcpServerResponse,
  SaveMcpServerResponse as ProtoSaveMcpServerResponse,
  SetConnectionGrantResponse as ProtoSetConnectionGrantResponse,
  StartConnectorOAuthResponse as ProtoStartConnectorOAuthResponse,
} from "@sigo/daemon-protocol";
import { z } from "zod";

import {
  approveMcpDriftResponseSchema,
  completeConnectorOAuthResponseSchema,
  connectConnectorTokenResponseSchema,
  connectionGrantSchema,
  connectionViewSchema,
  connectorManifestSchema,
  disconnectConnectorResponseSchema,
  executeConnectorToolResponseSchema,
  inspectMcpServerResponseSchema,
  listConnectorsResponseSchema,
  mcpFrozenManifestSchema,
  mcpManifestDiffSchema,
  refreshMcpServerResponseSchema,
  removeMcpServerResponseSchema,
  saveMcpServerResponseSchema,
  setConnectionGrantResponseSchema,
  startConnectorOAuthResponseSchema,
  type ApproveMcpDriftResponse,
  type CompleteConnectorOAuthResponse,
  type ConnectConnectorTokenResponse,
  type ConnectionGrant,
  type ConnectionView,
  type ConnectorManifest,
  type DisconnectConnectorResponse,
  type ExecuteConnectorToolResponse,
  type InspectMcpServerResponse,
  type ListConnectorsResponse,
  type McpFrozenManifest,
  type McpManifestDiff,
  type RefreshMcpServerResponse,
  type RemoveMcpServerResponse,
  type SaveMcpServerResponse,
  type SetConnectionGrantResponse,
  type StartConnectorOAuthResponse,
} from "../contract.ts";

const jsonObjectSchema = z.record(z.string(), z.unknown());

function parseJsonObject(raw: string): Record<string, unknown> {
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  const checked = jsonObjectSchema.safeParse(parsed);
  return checked.success ? checked.data : {};
}

function parseOptionalJson(raw: string | undefined): unknown {
  if (raw === undefined || raw.length === 0) return undefined;
  return JSON.parse(raw) as unknown;
}

export function decodeProtoConnectorManifest(proto: ProtoConnectorManifest): ConnectorManifest {
  return connectorManifestSchema.parse({
    id: proto.id,
    name: proto.name,
    shortCode: proto.shortCode,
    summary: proto.summary,
    kind: proto.kind,
    supportsOAuth: proto.supportsOauth,
    supportsToken: proto.supportsToken,
    defaultApiBaseUrl: proto.defaultApiBaseUrl,
    oauthAuthorizeUrl: proto.oauthAuthorizeUrl,
    oauthTokenUrl: proto.oauthTokenUrl,
    defaultScopes: [...proto.defaultScopes],
    tools: proto.tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      effect: tool.effect,
      providerAction: tool.providerAction,
      inputSchema: parseJsonObject(tool.inputSchemaJson),
    })),
  });
}

export function decodeProtoMcpManifest(proto: ProtoMcpFrozenManifest): McpFrozenManifest {
  return mcpFrozenManifestSchema.parse({
    connectionId: proto.connectionId,
    serverUrl: proto.serverUrl,
    serverName: proto.serverName,
    approvedAt: proto.approvedAt,
    approvedBy: proto.approvedBy,
    manifestHash: proto.manifestHash,
    lastCheckedAt: proto.lastCheckedAt,
    hasDrift: proto.hasDrift,
    tools: proto.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: parseJsonObject(tool.inputSchemaJson),
      schemaHash: tool.schemaHash,
      effect: tool.effect,
      enabled: tool.enabled,
      drifted: tool.drifted,
      ...(tool.driftSummary !== undefined && { driftSummary: tool.driftSummary }),
      ...(tool.liveDescription !== undefined && { liveDescription: tool.liveDescription }),
      ...(tool.liveInputSchemaJson !== undefined && {
        liveInputSchema: parseJsonObject(tool.liveInputSchemaJson),
      }),
      ...(tool.liveSchemaHash !== undefined && { liveSchemaHash: tool.liveSchemaHash }),
    })),
  });
}

export function decodeProtoMcpDiff(proto: ProtoMcpManifestDiff): McpManifestDiff {
  return mcpManifestDiffSchema.parse({
    hasDrift: proto.hasDrift,
    items: proto.items.map((item) => ({
      toolName: item.toolName,
      kind: item.kind,
      ...(item.frozenDescription !== undefined && { frozenDescription: item.frozenDescription }),
      ...(item.liveDescription !== undefined && { liveDescription: item.liveDescription }),
      ...(item.frozenSchemaHash !== undefined && { frozenSchemaHash: item.frozenSchemaHash }),
      ...(item.liveSchemaHash !== undefined && { liveSchemaHash: item.liveSchemaHash }),
    })),
  });
}

export function decodeProtoConnectionView(proto: ProtoConnectionView): ConnectionView {
  return connectionViewSchema.parse({
    id: proto.id,
    environmentId: proto.environmentId,
    connectorId: proto.connectorId,
    kind: proto.kind,
    displayName: proto.displayName,
    externalAccountId: proto.externalAccountId,
    externalAccountLabel: proto.externalAccountLabel,
    apiBaseUrl: proto.apiBaseUrl,
    scopes: [...proto.scopes],
    status: proto.status,
    ...(proto.lastError !== undefined && { lastError: proto.lastError }),
    ...(proto.hasAuthorizedAt && { authorizedAt: proto.authorizedAt }),
    updatedAt: proto.updatedAt,
    ...(proto.mcpServerUrl !== undefined && { mcpServerUrl: proto.mcpServerUrl }),
    ...(proto.mcpManifest !== undefined && {
      mcpManifest: decodeProtoMcpManifest(proto.mcpManifest),
    }),
  });
}

export function decodeProtoConnectionGrant(proto: ProtoConnectionGrant): ConnectionGrant {
  return connectionGrantSchema.parse({
    botId: proto.botId,
    connectionId: proto.connectionId,
    level: proto.level,
    ownWriteAuto: proto.ownWriteAuto,
    updatedAt: proto.updatedAt,
  });
}

export function decodeProtoListConnectorsResponse(
  proto: ProtoListConnectorsResponse,
): ListConnectorsResponse {
  return listConnectorsResponseSchema.parse({
    environmentId: proto.environmentId,
    catalog: proto.catalog.map(decodeProtoConnectorManifest),
    connections: proto.connections.map(decodeProtoConnectionView),
    grants: proto.grants.map(decodeProtoConnectionGrant),
  });
}

export function decodeProtoStartOAuthResponse(
  proto: ProtoStartConnectorOAuthResponse,
): StartConnectorOAuthResponse {
  return startConnectorOAuthResponseSchema.parse({
    state: proto.state,
    authorizeUrl: proto.authorizeUrl,
    redirectUri: proto.redirectUri,
    expiresAt: proto.expiresAt,
  });
}

export function decodeProtoCompleteOAuthResponse(
  proto: ProtoCompleteConnectorOAuthResponse,
): CompleteConnectorOAuthResponse {
  if (!proto.connection) throw new Error("CompleteConnectorOAuthResponse omitted connection.");
  return completeConnectorOAuthResponseSchema.parse({
    connection: decodeProtoConnectionView(proto.connection),
    ...(proto.grant !== undefined && { grant: decodeProtoConnectionGrant(proto.grant) }),
    updatedExisting: proto.updatedExisting,
  });
}

export function decodeProtoConnectTokenResponse(
  proto: ProtoConnectConnectorTokenResponse,
): ConnectConnectorTokenResponse {
  if (!proto.connection) throw new Error("ConnectConnectorTokenResponse omitted connection.");
  return connectConnectorTokenResponseSchema.parse({
    connection: decodeProtoConnectionView(proto.connection),
    ...(proto.grant !== undefined && { grant: decodeProtoConnectionGrant(proto.grant) }),
    updatedExisting: proto.updatedExisting,
  });
}

export function decodeProtoDisconnectResponse(
  proto: ProtoDisconnectConnectorResponse,
): DisconnectConnectorResponse {
  if (!proto.connection) throw new Error("DisconnectConnectorResponse omitted connection.");
  return disconnectConnectorResponseSchema.parse({
    connection: decodeProtoConnectionView(proto.connection),
  });
}

export function decodeProtoSetGrantResponse(
  proto: ProtoSetConnectionGrantResponse,
): SetConnectionGrantResponse {
  if (!proto.grant) throw new Error("SetConnectionGrantResponse omitted grant.");
  return setConnectionGrantResponseSchema.parse({
    grant: decodeProtoConnectionGrant(proto.grant),
  });
}

export function decodeProtoInspectMcpResponse(
  proto: ProtoInspectMcpServerResponse,
): InspectMcpServerResponse {
  return inspectMcpServerResponseSchema.parse({
    serverUrl: proto.serverUrl,
    serverName: proto.serverName,
    manifestHash: proto.manifestHash,
    tools: proto.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      wrappedDescription: tool.wrappedDescription,
      inputSchema: parseJsonObject(tool.inputSchemaJson),
      schemaHash: tool.schemaHash,
      effect: tool.effect,
    })),
  });
}

export function decodeProtoSaveMcpResponse(
  proto: ProtoSaveMcpServerResponse,
): SaveMcpServerResponse {
  if (!proto.connection || !proto.manifest) {
    throw new Error("SaveMcpServerResponse omitted connection or manifest.");
  }
  return saveMcpServerResponseSchema.parse({
    connection: decodeProtoConnectionView(proto.connection),
    manifest: decodeProtoMcpManifest(proto.manifest),
    ...(proto.grant !== undefined && { grant: decodeProtoConnectionGrant(proto.grant) }),
  });
}

export function decodeProtoRefreshMcpResponse(
  proto: ProtoRefreshMcpServerResponse,
): RefreshMcpServerResponse {
  if (!proto.connection || !proto.manifest || !proto.diff) {
    throw new Error("RefreshMcpServerResponse omitted connection, manifest, or diff.");
  }
  return refreshMcpServerResponseSchema.parse({
    connection: decodeProtoConnectionView(proto.connection),
    manifest: decodeProtoMcpManifest(proto.manifest),
    diff: decodeProtoMcpDiff(proto.diff),
  });
}

export function decodeProtoApproveMcpDriftResponse(
  proto: ProtoApproveMcpDriftResponse,
): ApproveMcpDriftResponse {
  if (!proto.connection || !proto.manifest) {
    throw new Error("ApproveMcpDriftResponse omitted connection or manifest.");
  }
  return approveMcpDriftResponseSchema.parse({
    connection: decodeProtoConnectionView(proto.connection),
    manifest: decodeProtoMcpManifest(proto.manifest),
  });
}

export function decodeProtoRemoveMcpResponse(
  proto: ProtoRemoveMcpServerResponse,
): RemoveMcpServerResponse {
  return removeMcpServerResponseSchema.parse({
    removed: proto.removed,
    connectionId: proto.connectionId,
  });
}

export function decodeProtoExecuteToolResponse(
  proto: ProtoExecuteConnectorToolResponse,
): ExecuteConnectorToolResponse {
  if (proto.ok) {
    const data = parseOptionalJson(proto.dataJson);
    return executeConnectorToolResponseSchema.parse({
      ok: true,
      text: proto.text,
      tainted: proto.tainted,
      effect: proto.effect,
      ...(data !== undefined && { data }),
    });
  }
  return executeConnectorToolResponseSchema.parse({
    ok: false,
    outcome: proto.outcome,
    code: proto.code,
    message: proto.message,
    ...(proto.decisionCardId !== undefined && { decisionCardId: proto.decisionCardId }),
    ...(proto.intentHash !== undefined && { intentHash: proto.intentHash }),
    ...(proto.diff !== undefined && { diff: decodeProtoMcpDiff(proto.diff) }),
  });
}
