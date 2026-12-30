import { revealHiddenCharacters } from "../contract.ts";
import type {
  ConnectionGrant,
  ConnectionGrantLevel,
  ConnectionStatus,
  ConnectionView,
  ConnectorCatalogEntry,
  ListConnectorsResponse,
} from "../contract.ts";

// The connections of a computer as Bot settings, the catalog and Settings show them (decision 0218).

/** What a row says about a connection. `offline`: its computer cannot be reached, which wins. */
export type ConnectionState = "connected" | "expired" | "unreviewed" | "changed" | "offline";

/** One connection of the computer. */
export interface ConnectionRow {
  readonly connection: ConnectionView;
  /** The service, or the name of a server that was added by URL. */
  readonly name: string;
  /** Absent for a server that was added by URL, and for a service that this version does not list. */
  readonly entry: ConnectorCatalogEntry | undefined;
  /** Whose account it is. Empty where the service has not said it and there is only one. */
  readonly account: string;
}

/** A connection, and what one Bot may do with it. */
export interface BotConnectionRow extends ConnectionRow {
  readonly level: ConnectionGrantLevel;
}

const STATES = {
  active: "connected",
  unreviewed: "unreviewed",
  changed: "changed",
  reauth_required: "expired",
} as const satisfies Record<ConnectionStatus, ConnectionState>;

export function connectionStateOf(row: ConnectionRow, offline = false): ConnectionState {
  return offline ? "offline" : STATES[row.connection.status];
}

/** The words for a state, and the one button that fixes it. */
export const CONNECTION_STATE_COPY: Readonly<
  Record<
    ConnectionState,
    { readonly label: string; readonly fix: "Reconnect" | "Review" | undefined }
  >
> = {
  connected: { label: "Connected", fix: undefined },
  expired: { label: "Sign-in expired", fix: "Reconnect" },
  unreviewed: { label: "Not reviewed", fix: "Review" },
  changed: { label: "Changed", fix: "Review" },
  offline: { label: "Computer offline", fix: undefined },
};

/** What two connections have in common when they are accounts of one connector. */
export function connectorKeyOf(connection: ConnectionView): string {
  return connection.serverUrl ?? connection.connectorId;
}

/**
 * Every connection of the computer, in an order that no change of one moves: the services as the
 * catalog lists them, then the rest by name.
 */
export function listConnectionRows(data: ListConnectorsResponse): readonly ConnectionRow[] {
  const entries = new Map(data.catalog.map((entry, index) => [entry.id, { entry, index }]));
  const rows = data.connections.map((connection) => {
    const listed = connection.kind === "catalog" ? entries.get(connection.connectorId) : undefined;
    const row: ConnectionRow = {
      connection,
      entry: listed?.entry,
      name: listed?.entry.name ?? revealHiddenCharacters(connection.displayName),
      account: accountOf(connection, data.connections),
    };
    return { row, index: listed?.index ?? data.catalog.length };
  });
  return rows
    .toSorted(
      (a, b) =>
        a.index - b.index ||
        a.row.name.localeCompare(b.row.name) ||
        a.row.connection.id.localeCompare(b.row.connection.id),
    )
    .map(({ row }) => row);
}

/** The same connections with the level that this Bot has on each. */
export function listBotConnections(
  data: ListConnectorsResponse,
  botId: string,
): readonly BotConnectionRow[] {
  const levels = new Map(
    data.grants
      .filter((grant) => grant.botId === botId)
      .map((grant) => [grant.connectionId, grant.level]),
  );
  return listConnectionRows(data).map((row) =>
    Object.assign(row, { level: levels.get(row.connection.id) ?? "off" }),
  );
}

/** The other account of the same connector that a Bot uses. A Bot has one at a time. */
export function otherInUse(
  rows: readonly BotConnectionRow[],
  connection: ConnectionView,
): BotConnectionRow | undefined {
  const key = connectorKeyOf(connection);
  return rows.find(
    (row) =>
      row.level !== "off" &&
      row.connection.id !== connection.id &&
      connectorKeyOf(row.connection) === key,
  );
}

function accountOf(connection: ConnectionView, all: readonly ConnectionView[]): string {
  if (connection.kind === "owner_added") return hostOf(connection.serverUrl ?? "");
  const label = connection.externalAccountLabel;
  const twins = all.filter(
    (other) =>
      connectorKeyOf(other) === connectorKeyOf(connection) && other.externalAccountLabel === label,
  );
  if (twins.length < 2 || connection.authorizedAt === undefined) return label;
  const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
    connection.authorizedAt,
  );
  return label ? `${label}, since ${day}` : `Since ${day}`;
}

function hostOf(address: string): string {
  return URL.canParse(address) ? new URL(address).host : address;
}

/**
 * The list after this Bot got `level` on a connection. Any level but `off` turns off the other
 * account of the same connector, as the Host daemon does.
 */
export function withGrant(
  data: ListConnectorsResponse,
  botId: string,
  connectionId: string,
  level: ConnectionGrantLevel,
): ListConnectorsResponse {
  const connection = data.connections.find((item) => item.id === connectionId);
  if (!connection) return data;
  const key = connectorKeyOf(connection);
  const siblings = new Set(
    data.connections.filter((item) => connectorKeyOf(item) === key).map((item) => item.id),
  );
  const previous = data.grants.find(
    (grant) => grant.botId === botId && grant.connectionId === connectionId,
  );
  const next: ConnectionGrant = {
    botId,
    connectionId,
    level,
    updatedAt: previous?.updatedAt ?? connection.updatedAt,
  };
  const others = data.grants.flatMap((grant) => {
    if (grant.botId !== botId || !siblings.has(grant.connectionId)) return [grant];
    if (grant.connectionId === connectionId) return [];
    return [level === "off" ? grant : Object.assign({}, grant, { level: "off" as const })];
  });
  return { ...data, grants: [...others, next] };
}

/** A Bot proposal can use an existing sign-in when there is only one account to choose. */
export function proposalConnection(
  data: ListConnectorsResponse,
  connectorId: string,
): string | undefined {
  const active = data.connections.filter(
    (item) =>
      item.kind === "catalog" && item.connectorId === connectorId && item.status === "active",
  );
  return active.length === 1 ? active[0]?.id : undefined;
}
