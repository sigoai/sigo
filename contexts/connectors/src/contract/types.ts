/** Migration namespace for the `@sigo/connectors` bounded context (ADR-0031). */
export const CONNECTORS_NAMESPACE = "connectors" as const;

/** Required SQLite table/index/trigger prefix for `@sigo/connectors` in `bots.sqlite`. */
export const CONNECTORS_TABLE_PREFIX = "conn_" as const;

export const FIRST_PARTY_CONNECTOR_IDS = ["github", "linear", "sentry", "slack"] as const;
export type FirstPartyConnectorId = (typeof FIRST_PARTY_CONNECTOR_IDS)[number];

export const CONNECTOR_KINDS = ["first_party", "mcp"] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

export const CONNECTOR_AUTH_MODES = ["oauth_pkce", "token", "mcp_bearer", "mcp_none"] as const;
export type ConnectorAuthMode = (typeof CONNECTOR_AUTH_MODES)[number];

export const CONNECTION_STATUSES = [
  "authorizing",
  "active",
  "reauth_required",
  "disconnected",
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const CONNECTION_GRANT_LEVELS = ["off", "read", "write"] as const;
export type ConnectionGrantLevel = (typeof CONNECTION_GRANT_LEVELS)[number];

export const CONNECTOR_EFFECT_CLASSES = ["read", "own_write", "external_send"] as const;
export type ConnectorEffectClass = (typeof CONNECTOR_EFFECT_CLASSES)[number];

/** Host daemon HTTP API paths for `@sigo/connectors` (ADR-0014 / ADR-0031). */
export const CONNECTOR_API_PATHS: {
  readonly list: "/api/connectors/list";
  readonly oauthStart: "/api/connectors/oauth/start";
  readonly oauthComplete: "/api/connectors/oauth/complete";
  readonly tokenConnect: "/api/connectors/token/connect";
  readonly disconnect: "/api/connectors/disconnect";
  readonly setGrant: "/api/connectors/grants/set";
  readonly mcpInspect: "/api/connectors/mcp/inspect";
  readonly mcpSave: "/api/connectors/mcp/save";
  readonly mcpRefresh: "/api/connectors/mcp/refresh";
  readonly mcpApproveDrift: "/api/connectors/mcp/approve-drift";
  readonly mcpRemove: "/api/connectors/mcp/remove";
  readonly execute: "/api/connectors/execute";
} = {
  list: "/api/connectors/list",
  oauthStart: "/api/connectors/oauth/start",
  oauthComplete: "/api/connectors/oauth/complete",
  tokenConnect: "/api/connectors/token/connect",
  disconnect: "/api/connectors/disconnect",
  setGrant: "/api/connectors/grants/set",
  mcpInspect: "/api/connectors/mcp/inspect",
  mcpSave: "/api/connectors/mcp/save",
  mcpRefresh: "/api/connectors/mcp/refresh",
  mcpApproveDrift: "/api/connectors/mcp/approve-drift",
  mcpRemove: "/api/connectors/mcp/remove",
  execute: "/api/connectors/execute",
};

/** Tool declared by a first-party Connector manifest with a fixed `EffectClass`. */
export interface ConnectorToolManifest {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly effect: ConnectorEffectClass;
  readonly providerAction: string;
  readonly inputSchema: Record<string, unknown>;
}

/** Definition of a first-party external service Connector. */
export interface ConnectorManifest {
  readonly id: FirstPartyConnectorId;
  readonly name: string;
  readonly shortCode: string;
  readonly summary: string;
  readonly kind: "first_party";
  readonly supportsOAuth: boolean;
  readonly supportsToken: boolean;
  readonly defaultApiBaseUrl: string;
  readonly oauthAuthorizeUrl: string;
  readonly oauthTokenUrl: string;
  readonly defaultScopes: readonly string[];
  readonly tools: readonly ConnectorToolManifest[];
}

/** One tool frozen inside a `McpFrozenManifest` snapshot. */
export interface McpFrozenTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly schemaHash: string;
  readonly effect: ConnectorEffectClass;
  readonly enabled: boolean;
  readonly drifted: boolean;
  readonly driftSummary?: string | undefined;
  readonly liveDescription?: string | undefined;
  readonly liveInputSchema?: Record<string, unknown> | undefined;
  readonly liveSchemaHash?: string | undefined;
}

/** Owner-reviewed frozen manifest for an owner-added remote MCP server. */
export interface McpFrozenManifest {
  readonly connectionId: string;
  readonly serverUrl: string;
  readonly serverName: string;
  readonly approvedAt: number;
  readonly approvedBy: string;
  readonly manifestHash: string;
  readonly lastCheckedAt: number;
  readonly hasDrift: boolean;
  readonly tools: readonly McpFrozenTool[];
}

export type McpToolDriftKind = "added" | "removed" | "description_changed" | "schema_changed";

/** Individual schema or description drift item surfaced for user review. */
export interface McpToolDriftItem {
  readonly toolName: string;
  readonly kind: McpToolDriftKind;
  readonly frozenDescription?: string | undefined;
  readonly liveDescription?: string | undefined;
  readonly frozenSchemaHash?: string | undefined;
  readonly liveSchemaHash?: string | undefined;
}

/** Comparison result between a frozen MCP manifest and a live `tools/list` response. */
export interface McpManifestDiff {
  readonly hasDrift: boolean;
  readonly items: readonly McpToolDriftItem[];
}

/**
 * Environment-scoped public projection of a `Connection`.
 * Never includes OAuth tokens, refresh tokens, API keys, or encrypted ciphertexts.
 */
export interface ConnectionView {
  readonly id: string;
  readonly environmentId: string;
  readonly connectorId: string;
  readonly kind: ConnectorKind;
  readonly displayName: string;
  readonly externalAccountId: string;
  readonly externalAccountLabel: string;
  readonly apiBaseUrl: string;
  readonly scopes: readonly string[];
  readonly status: ConnectionStatus;
  readonly lastError?: string | undefined;
  readonly authorizedAt?: number | undefined;
  readonly updatedAt: number;
  readonly mcpServerUrl?: string | undefined;
  readonly mcpManifest?: McpFrozenManifest | undefined;
}

/** Per-Bot authorization grant over an environment-level `Connection`. */
export interface ConnectionGrant {
  readonly botId: string;
  readonly connectionId: string;
  readonly level: ConnectionGrantLevel;
  readonly ownWriteAuto: boolean;
  readonly updatedAt: number;
}

/** Exported Bot grant metadata consumed by Stage 6 `BotMigrationBundle` (SIGO-379). */
export interface BotMigrationGrantRecord {
  readonly connectionId: string;
  readonly connectorId: string;
  readonly kind: ConnectorKind;
  readonly externalAccountId: string;
  readonly externalAccountLabel: string;
  readonly level: ConnectionGrantLevel;
  readonly ownWriteAuto: boolean;
}

/** Structured `details` payload attached to a conversational `settingKind: "connect"` SettingsCard. */
export type ConnectServicesSettingDetails = {
  readonly connectorIds: readonly FirstPartyConnectorId[];
  readonly preset?: string | undefined;
  readonly requestedBy?: "onboarding" | "conversation" | undefined;
};

/** Deterministic read-only condition probe result for Stage 5 Routines (`@sigo/routines`). */
export interface ConnectorConditionReading {
  readonly connectionId: string;
  readonly connectorId: string;
  readonly metric: string;
  readonly value: number;
  readonly items: readonly Record<string, unknown>[];
  readonly checkedAt: number;
}
