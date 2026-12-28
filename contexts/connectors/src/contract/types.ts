/** Where the server of a connection comes from. */
export const CONNECTION_KINDS = ["catalog", "owner_added"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

export const CONNECTOR_SIGN_IN_METHODS = ["oauth", "device_code", "token"] as const;
export type ConnectorSignInMethod = (typeof CONNECTOR_SIGN_IN_METHODS)[number];

/**
 * Of a server that the owner added, and no tool of it runs until the review: `unreviewed` waits for
 * the first one, `changed` no longer offers the tools that were reviewed.
 */
export const CONNECTION_STATUSES = ["active", "unreviewed", "changed", "reauth_required"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const CONNECTION_GRANT_LEVELS = ["off", "read", "write"] as const;
export type ConnectionGrantLevel = (typeof CONNECTION_GRANT_LEVELS)[number];

export const CONNECTOR_EFFECT_CLASSES = [
  "read",
  "secret_read",
  "own_write",
  "external_send",
] as const;
export type ConnectorEffectClass = (typeof CONNECTOR_EFFECT_CLASSES)[number];

/** One service of the catalog that ships with the Host daemon (ADR-0110). */
export interface ConnectorCatalogEntry {
  readonly id: string;
  readonly name: string;
  /** One line for the owner. */
  readonly description: string;
  readonly category: string;
  /** Name of the brand mark to draw. */
  readonly mark: string;
  /** Address of the service's remote MCP server. */
  readonly serverUrl: string;
  /** The preferred way first. */
  readonly signIn: readonly ConnectorSignInMethod[];
  /** Tools of the server that only change something of the Bot's own. */
  readonly ownWriteTools: readonly string[];
  /** Page of the service where the owner chooses what Sigo may see, where that is a choice. */
  readonly accessUrl?: string | undefined;
}

export const MCP_DRIFT_KINDS = ["added", "changed", "removed"] as const;
/** Why a tool is drifted. No review has covered an `added` tool. */
export type McpDriftKind = (typeof MCP_DRIFT_KINDS)[number];

/** One tool frozen inside a `McpFrozenManifest` snapshot. */
export interface McpFrozenTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly schemaHash: string;
  readonly effect: ConnectorEffectClass;
  readonly enabled: boolean;
  readonly drifted: boolean;
  /** Absent without drift and from older Host daemons. */
  readonly driftKind?: McpDriftKind | undefined;
  readonly driftSummary?: string | undefined;
  readonly liveDescription?: string | undefined;
  readonly liveInputSchema?: Record<string, unknown> | undefined;
  readonly liveSchemaHash?: string | undefined;
  readonly liveEffect?: ConnectorEffectClass | undefined;
}

/** Owner-reviewed frozen manifest for an owner-added remote MCP server. */
export interface McpFrozenManifest {
  readonly connectionId: string;
  readonly serverUrl: string;
  readonly serverName: string;
  /** Zero until the owner approved the tools once. */
  readonly approvedAt: number;
  readonly approvedBy: string;
  readonly manifestHash: string;
  readonly lastCheckedAt: number;
  readonly hasDrift: boolean;
  readonly tools: readonly McpFrozenTool[];
  /**
   * Hash of what approving the drift would freeze. Absent without drift, and for a drift that an
   * older Host daemon recorded: checking the server again sets it.
   */
  readonly liveManifestHash?: string | undefined;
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
  readonly frozenEffect?: ConnectorEffectClass | undefined;
  readonly liveEffect?: ConnectorEffectClass | undefined;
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
  /** A catalog id, whose entry may be missing, or `mcp` for a server that the owner added. */
  readonly connectorId: string;
  readonly kind: ConnectionKind;
  readonly displayName: string;
  /** Empty while the service has not said whose account it is. */
  readonly externalAccountId: string;
  readonly externalAccountLabel: string;
  readonly scopes: readonly string[];
  readonly status: ConnectionStatus;
  readonly lastError?: string | undefined;
  readonly authorizedAt?: number | undefined;
  readonly updatedAt: number;
  /** Set with `mcpManifest` for a server that the owner added. */
  readonly serverUrl?: string | undefined;
  readonly mcpManifest?: McpFrozenManifest | undefined;
}

/** Per-Bot authorization grant over an environment-level `Connection`. */
export interface ConnectionGrant {
  readonly botId: string;
  readonly connectionId: string;
  readonly level: ConnectionGrantLevel;
  readonly updatedAt: number;
}

/** How many servers the owner may add by address. Services of the catalog do not count. */
export interface AddedServerLimit {
  /** Name of the plan, such as `Pro`. */
  readonly plan: string;
  readonly servers: number;
  readonly used: number;
}

/** Structured `details` payload attached to a conversational `settingKind: "connect"` SettingsCard. */
export type ConnectServicesSettingDetails = {
  readonly connectorIds: readonly string[];
  readonly preset?: string | undefined;
  readonly requestedBy?: "onboarding" | "conversation" | undefined;
};
