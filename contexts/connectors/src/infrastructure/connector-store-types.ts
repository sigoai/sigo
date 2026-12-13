import type { SqliteStore } from "@sigo/sqlite-store";

import type {
  ConnectionGrantLevel,
  ConnectionStatus,
  ConnectorKind,
  FirstPartyConnectorId,
} from "../contract.ts";

export interface StoredConnectionSecret {
  readonly accessToken?: string | undefined;
  readonly refreshToken?: string | undefined;
  readonly tokenType?: string | undefined;
  readonly expiresAt?: number | undefined;
  readonly bearerToken?: string | undefined;
}

export interface OAuthStateRecord {
  readonly state: string;
  readonly environmentId: string;
  readonly connectorId: FirstPartyConnectorId;
  readonly botId?: string | undefined;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly returnTo: string;
  readonly apiBaseUrl: string;
  readonly oauthTokenUrl: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto: boolean;
  readonly expiresAt: number;
  readonly createdAt: number;
}

export interface UpsertConnectionInput {
  readonly connectorId: string;
  readonly kind: ConnectorKind;
  readonly displayName: string;
  readonly externalAccountId: string;
  readonly externalAccountLabel: string;
  readonly apiBaseUrl: string;
  readonly scopes: readonly string[];
  readonly status: ConnectionStatus;
  readonly secret?: StoredConnectionSecret | undefined;
  readonly lastError?: string | undefined;
  readonly mcpServerUrl?: string | undefined;
  readonly now: number;
}

export interface SaveOAuthStateInput {
  readonly state: string;
  readonly connectorId: FirstPartyConnectorId;
  readonly botId?: string | undefined;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly returnTo: string;
  readonly apiBaseUrl: string;
  readonly oauthTokenUrl: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly grantLevel?: ConnectionGrantLevel | undefined;
  readonly ownWriteAuto: boolean;
  readonly expiresAt: number;
  readonly now: number;
}

export interface ConnectorStoreOptions {
  readonly sqlite: SqliteStore;
  readonly vault: import("./vault.ts").ConnectorVault;
  readonly environmentId: string;
}
