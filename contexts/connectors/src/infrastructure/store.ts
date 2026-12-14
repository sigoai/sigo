import type { SqliteStore } from "@sigo/sqlite-store";

import { createConnectionMethods, type ConnectionMethods } from "./connector-store-connections.ts";
import { createGrantMethods, type GrantMethods } from "./connector-store-grants.ts";
import { createOAuthStateMethods, type OAuthStateMethods } from "./connector-store-oauth.ts";
import type { ConnectorStoreOptions } from "./connector-store-types.ts";

export type {
  ConnectorStoreOptions,
  OAuthStateRecord,
  SaveOAuthStateInput,
  StoredConnectionSecret,
  UpsertConnectionInput,
} from "./connector-store-types.ts";

/** Authoritative SQLite store for `conn_*` tables inside `bots.sqlite`. */
export interface ConnectorStore extends ConnectionMethods, OAuthStateMethods, GrantMethods {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
}

/** Create the SQLite-backed `ConnectorStore` operating on `conn_*` tables inside `bots.sqlite`. */
export function createConnectorStore(options: ConnectorStoreOptions): ConnectorStore {
  const connections = createConnectionMethods(options);
  const oauthState = createOAuthStateMethods(options.sqlite, options.environmentId);
  const grants = createGrantMethods(options.sqlite, (connectionId, tx) =>
    connections.getConnection(connectionId, tx),
  );
  return {
    sqlite: options.sqlite,
    environmentId: options.environmentId,
    ...connections,
    ...oauthState,
    ...grants,
  };
}
