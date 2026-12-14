import type { SqliteExecutor } from "@sigo/sqlite-store";

import type {
  ApproveMcpDriftRequest,
  ApproveMcpDriftResponse,
  BotMigrationGrantRecord,
  CompleteConnectorOAuthRequest,
  CompleteConnectorOAuthResponse,
  ConnectConnectorTokenRequest,
  ConnectConnectorTokenResponse,
  ConnectionGrant,
  ConnectionView,
  ConnectorConditionReading,
  ConnectorEffectClass,
  DisconnectConnectorResponse,
  ExecuteConnectorToolRequest,
  ExecuteConnectorToolResponse,
  FirstPartyConnectorId,
  InspectMcpServerRequest,
  InspectMcpServerResponse,
  ListConnectorsResponse,
  RefreshMcpServerResponse,
  RemoveMcpServerResponse,
  SaveMcpServerRequest,
  SaveMcpServerResponse,
  SetConnectionGrantRequest,
  SetConnectionGrantResponse,
  StartConnectorOAuthRequest,
  StartConnectorOAuthResponse,
} from "../contract.ts";
import type { ConnectorStore } from "../infrastructure/store.ts";

export const OAUTH_STATE_TTL_MS: number = 10 * 60 * 1_000;

export type ConnectorServiceErrorCode =
  | "invalid_request"
  | "connection_not_found"
  | "invalid_oauth_state"
  | "auth_failed"
  | "manifest_changed_during_review"
  | "upstream_error";

/** Typed domain error surfaced by `ConnectorService` for stable Host daemon HTTP error mapping. */
export class ConnectorServiceError extends Error {
  readonly code: ConnectorServiceErrorCode;

  constructor(code: ConnectorServiceErrorCode, message: string) {
    super(message);
    this.name = "ConnectorServiceError";
    this.code = code;
  }
}

export interface OpenConnectorGuardrailInput {
  readonly botId: string;
  readonly connectionId: string;
  readonly toolName: string;
  readonly effect: ConnectorEffectClass;
  readonly ruleId: string;
  readonly ruleLabel: string;
  readonly actionCommand: string;
  readonly detail: string;
  readonly intentHash: string;
  readonly tainted: boolean;
}

export interface ConnectorServiceOptions {
  readonly store: ConnectorStore;
  readonly defaultRelayOrigin?: (() => string | undefined) | undefined;
  readonly defaultClientIds?: Partial<Record<FirstPartyConnectorId, string>> | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
  readonly onOpenGuardrailDecision?:
    | ((input: OpenConnectorGuardrailInput) => { readonly cardId: string } | undefined)
    | undefined;
}

export interface ImportBotGrantsResult {
  readonly importedCount: number;
  readonly boundToExistingCount: number;
  readonly pendingReauthCount: number;
}

/** Application service for `@sigo/connectors` inside Host daemon (ADR-0030 / ADR-0031). */
export interface ConnectorService {
  readonly environmentId: string;
  readonly store: ConnectorStore;
  listConnectors(botId?: string): ListConnectorsResponse;
  getConnection(connectionId: string): ConnectionView | undefined;
  findBotConnectionForConnector(
    botId: string,
    connectorId: string,
  ):
    | { readonly connection: ConnectionView; readonly grant: ConnectionGrant | undefined }
    | undefined;
  startOAuth(input: StartConnectorOAuthRequest): StartConnectorOAuthResponse;
  completeOAuth(input: CompleteConnectorOAuthRequest): Promise<CompleteConnectorOAuthResponse>;
  connectWithToken(input: ConnectConnectorTokenRequest): Promise<ConnectConnectorTokenResponse>;
  disconnectConnection(connectionId: string): DisconnectConnectorResponse | undefined;
  setGrant(input: SetConnectionGrantRequest, tx?: SqliteExecutor): SetConnectionGrantResponse;
  exportBotGrants(botId: string): BotMigrationGrantRecord[];
  /**
   * Import migrated connector grants for a Bot without ever transferring credentials:
   * - If a matching active connection exists on this environment (`connectorId`, `kind`, `externalAccountId`), binds the grant directly.
   * - Otherwise creates a credential-free `reauth_required` placeholder connection and binds a `disabled` grant until re-authorized.
   */
  importBotGrants(
    botId: string,
    grants: readonly BotMigrationGrantRecord[],
    tx?: SqliteExecutor,
  ): ImportBotGrantsResult;
  inspectMcpServer(input: InspectMcpServerRequest): Promise<InspectMcpServerResponse>;
  saveMcpServer(input: SaveMcpServerRequest, approvedBy: string): Promise<SaveMcpServerResponse>;
  refreshMcpServer(connectionId: string): Promise<RefreshMcpServerResponse>;
  approveMcpDrift(
    input: ApproveMcpDriftRequest,
    approvedBy: string,
  ): Promise<ApproveMcpDriftResponse>;
  removeMcpServer(connectionId: string): RemoveMcpServerResponse | undefined;
  executeTool(input: ExecuteConnectorToolRequest): Promise<ExecuteConnectorToolResponse>;
  readCondition(input: {
    readonly botId: string;
    readonly connectionId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly metric: string;
  }): Promise<ConnectorConditionReading>;
}
