import type {
  ConnectionGrant,
  ConnectionGrantLevel,
  ConnectionView,
  ConnectorManifest,
  FirstPartyConnectorId,
  ListConnectorsResponse,
} from "../contract.ts";

export * from "../contract.ts";

/** Joined view of a first-party Connector manifest with its environment Connection(s) and Bot grant. */
export interface BotFirstPartyServiceRow {
  readonly manifest: ConnectorManifest;
  readonly connection: ConnectionView | undefined;
  readonly grant: ConnectionGrant | undefined;
  readonly connectedForBot: boolean;
}

/** Joined view of an owner-added remote MCP Connection and its Bot grant. */
export interface BotMcpServiceRow {
  readonly connection: ConnectionView;
  readonly grant: ConnectionGrant | undefined;
  readonly driftedCount: number;
}

/** Project environment Connections and per-Bot grants into display rows for SettingsCard and Connected services. */
export function projectBotConnectedServices(
  data: ListConnectorsResponse,
  botId: string,
  filterConnectorIds?: readonly FirstPartyConnectorId[],
): {
  readonly firstParty: readonly BotFirstPartyServiceRow[];
  readonly mcp: readonly BotMcpServiceRow[];
} {
  const grantsByConn = new Map<string, ConnectionGrant>();
  for (const grant of data.grants) {
    if (grant.botId === botId) {
      grantsByConn.set(grant.connectionId, grant);
    }
  }

  const allowedSet = filterConnectorIds ? new Set<string>(filterConnectorIds) : undefined;
  const firstParty: BotFirstPartyServiceRow[] = [];
  for (const manifest of data.catalog) {
    if (allowedSet && !allowedSet.has(manifest.id)) continue;
    const matching = data.connections.filter(
      (c) => c.kind === "first_party" && c.connectorId === manifest.id,
    );
    const active = matching.find((c) => c.status === "active") ?? matching[0];
    const grant = active ? grantsByConn.get(active.id) : undefined;
    firstParty.push({
      manifest,
      connection: active,
      grant,
      connectedForBot:
        active !== undefined &&
        active.status === "active" &&
        grant !== undefined &&
        grant.level !== "off",
    });
  }

  const mcp: BotMcpServiceRow[] = data.connections
    .filter((c) => c.kind === "mcp")
    .map((connection) => {
      const grant = grantsByConn.get(connection.id);
      const driftedCount = connection.mcpManifest?.tools.filter((tool) => tool.drifted).length ?? 0;
      return { connection, grant, driftedCount };
    });

  return { firstParty, mcp };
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

export * from "./queries.ts";
