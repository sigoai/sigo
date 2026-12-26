import { DOMAIN_CODES, isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";

import {
  CONNECTION_GRANT_LEVELS,
  type ConnectionGrant,
  type ConnectionGrantLevel,
  type ConnectionKind,
  type ConnectionStatus,
  type ConnectionView,
  type ConnectorCatalogEntry,
  type ListConnectorsResponse,
} from "../contract.ts";

export * from "../contract.ts";

/** A catalog service with one connection of the computer and what this Bot may do with it. */
export interface BotServiceRow {
  readonly connectorId: string;
  readonly name: string;
  /** Absent for a sign-in to a service that this version of Sigo does not list. */
  readonly entry: ConnectorCatalogEntry | undefined;
  readonly connection: ConnectionView | undefined;
  readonly grant: ConnectionGrant | undefined;
  readonly connectedForBot: boolean;
}

/** A server that the owner added, and what this Bot may do with it. */
export interface BotOwnerAddedRow {
  readonly connection: ConnectionView;
  readonly grant: ConnectionGrant | undefined;
  readonly driftedCount: number;
}

/** The rows of a Bot's Connectors. `onlyIds` keeps the services with these ids. */
export function projectBotConnectors(
  data: ListConnectorsResponse,
  botId: string,
  onlyIds?: readonly string[],
): {
  readonly services: readonly BotServiceRow[];
  readonly ownerAdded: readonly BotOwnerAddedRow[];
} {
  const grants = new Map(
    data.grants
      .filter((grant) => grant.botId === botId)
      .map((grant) => [grant.connectionId, grant] as const),
  );
  const signIns = data.connections.filter((connection) => connection.kind === "catalog");
  const entries = new Map(data.catalog.map((entry) => [entry.id, entry] as const));
  const ids = [...new Set([...entries.keys(), ...signIns.map((item) => item.connectorId)])];

  const services = ids
    .filter((id) => onlyIds === undefined || onlyIds.includes(id))
    .flatMap((connectorId): BotServiceRow[] => {
      const entry = entries.get(connectorId);
      const all = signIns.filter((connection) => connection.connectorId === connectorId);
      const live = all.filter((connection) => connection.status !== "disconnected");
      // What is left of a disconnected service matters only while nothing replaced it.
      const shown = live.length > 0 ? live : [all[0]];
      return shown.map((connection) => {
        const grant = connection && grants.get(connection.id);
        return {
          connectorId,
          name: entry?.name ?? connection?.displayName ?? connectorId,
          entry,
          connection,
          grant,
          connectedForBot:
            connection?.status === "active" && grant !== undefined && grant.level !== "off",
        };
      });
    });

  const ownerAdded = data.connections
    .filter((connection) => connection.kind === "owner_added")
    .map((connection) => ({
      connection,
      grant: grants.get(connection.id),
      driftedCount: connection.mcpManifest?.tools.filter((tool) => tool.drifted).length ?? 0,
    }));

  return { services, ownerAdded };
}

/** The levels a Bot can have on a connection. Every tool of an added server asks each time. */
export function grantLevelsOf(kind: ConnectionKind): readonly ConnectionGrantLevel[] {
  return kind === "owner_added" ? ["off", "write"] : CONNECTION_GRANT_LEVELS;
}

/** Human-readable label for a per-Bot ConnectionGrant level (Design Decision 0137). */
export function formatGrantLevelLabel(level: ConnectionGrantLevel): string {
  switch (level) {
    case "off":
      return "No access";
    case "read":
      return "Read";
    case "write":
      return "Read and write";
  }
}

/** The state of a connection as the owner reads it (ADR-0107). */
export function formatConnectionStatus(status: ConnectionStatus): string {
  switch (status) {
    case "active":
      return "Connected";
    case "changed":
      return "Changed";
    case "reauth_required":
      return "Sign-in expired";
    case "disconnected":
      return "Not connected";
  }
}

/** Why the Connectors of a computer cannot be shown, with the next step. */
export function connectorsProblem(error: unknown): string {
  if (isDaemonRpcError(error)) {
    if (error.domainCode === DOMAIN_CODES.UPDATE_CLIENT) {
      return "Update Sigo on this device to use Connectors.";
    }
    if (error.status === StatusCode.UNIMPLEMENTED) {
      return "Update Sigo on the computer that runs this Bot to use Connectors.";
    }
  }
  return "Could not load Connectors. Check the connection to the computer.";
}

/** The Host daemon's message for a failure that it explains to the owner, or else `fallback`. */
export function connectorErrorText(error: unknown, fallback: string): string {
  const explained =
    isDaemonRpcError(error) &&
    (error.domainCode === DOMAIN_CODES.ACCOUNT_MISMATCH ||
      error.domainCode === DOMAIN_CODES.UNSUPPORTED);
  return explained ? error.rpcMessage : fallback;
}

export * from "./queries.ts";
