import type { ConnectorCatalogEntry, ListConnectorsResponse } from "../contract.ts";
import { listBotConnections, type BotConnectionRow } from "./connection-list.ts";

// What `Add a connector` offers one Bot (decision 0218).

export const CONNECTOR_KINDS = ["Code", "Planning", "Operations"] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

/** Categories of `catalog.json` by the kind that shortens the list. */
const KIND_OF_CATEGORY: Readonly<Record<string, ConnectorKind>> = {
  development: "Code",
  planning: "Planning",
  knowledge: "Planning",
  monitoring: "Operations",
  infrastructure: "Operations",
};

/** A connection of the computer that this Bot does not use. */
export interface UnusedConnection {
  readonly row: BotConnectionRow;
  /** Account and the other Bots that use it. */
  readonly detail: string;
  /** Another account of the service can be connected from here. */
  readonly another: boolean;
}

/** A service that has no connection which this Bot could turn on. */
export interface OfferedService {
  readonly entry: ConnectorCatalogEntry;
  /** The connection that this Bot uses. */
  readonly inUse: BotConnectionRow | undefined;
}

export interface CatalogList {
  readonly unused: readonly UnusedConnection[];
  readonly services: readonly OfferedService[];
  /** The kinds to choose from; empty while there is only one. */
  readonly kinds: readonly ConnectorKind[];
}

export function listCatalog(
  data: ListConnectorsResponse,
  bot: { readonly id: string },
  /** Names of the Bots on this computer, as far as they are known. */
  botNames: ReadonlyMap<string, string>,
): CatalogList {
  const rows = listBotConnections(data, bot.id);
  const seen = new Set<string>();
  const unused = rows
    .filter((row) => row.level === "off")
    .map((row): UnusedConnection => {
      const first = row.entry !== undefined && !seen.has(row.entry.id);
      if (row.entry) seen.add(row.entry.id);
      const users = data.grants.flatMap((grant) => {
        const name = botNames.get(grant.botId);
        return grant.connectionId === row.connection.id && grant.level !== "off" && name
          ? [name]
          : [];
      });
      return {
        row,
        another: first,
        detail: [row.account, users.length > 0 && `used by ${nameSome(users)}`]
          .filter(Boolean)
          .join(" · "),
      };
    });
  const services = data.catalog
    .filter((entry) => !seen.has(entry.id))
    .map((entry) => ({
      entry,
      inUse: rows.find((row) => row.entry?.id === entry.id && row.level !== "off"),
    }));
  const present = new Set(data.catalog.map(kindOf));
  const kinds = CONNECTOR_KINDS.filter((kind) => present.has(kind));
  return { unused, services, kinds: kinds.length > 1 ? kinds : [] };
}

/** A service with one connection of the computer, or with none. */
export interface BotServiceRow {
  readonly connectorId: string;
  readonly name: string;
  /** Absent for a sign-in to a service that this version of Sigo does not list. */
  readonly entry: ConnectorCatalogEntry | undefined;
  readonly row: BotConnectionRow | undefined;
}

/** Every service with its connections and what this Bot may do. `onlyIds` keeps those services. */
export function listBotServices(
  data: ListConnectorsResponse,
  botId: string,
  onlyIds?: readonly string[],
): readonly BotServiceRow[] {
  const signIns = listBotConnections(data, botId).filter(
    ({ connection }) => connection.kind === "catalog",
  );
  const services = data.catalog.flatMap((entry): BotServiceRow[] => {
    const rows = signIns.filter((row) => row.entry === entry);
    const shown = rows.length > 0 ? rows : [undefined];
    return shown.map((row) => ({ connectorId: entry.id, name: entry.name, entry, row }));
  });
  const unlisted = signIns
    .filter((row) => row.entry === undefined)
    .map((row): BotServiceRow => ({
      connectorId: row.connection.connectorId,
      name: row.name,
      entry: undefined,
      row,
    }));
  return [...services, ...unlisted].filter(
    ({ connectorId }) => onlyIds === undefined || onlyIds.includes(connectorId),
  );
}

/** Shortens the list to one kind and to the services whose name has the typed text. */
export function filterCatalog(
  list: CatalogList,
  typed: string,
  kind: ConnectorKind | undefined,
): Pick<CatalogList, "unused" | "services"> {
  const wanted = typed.trim().toLowerCase();
  const matches = (name: string, entry: ConnectorCatalogEntry | undefined) =>
    name.toLowerCase().includes(wanted) &&
    (kind === undefined || (entry !== undefined && kindOf(entry) === kind));
  return {
    unused: list.unused.filter(({ row }) => matches(row.name, row.entry)),
    services: list.services.filter(({ entry }) => matches(entry.name, entry)),
  };
}

function kindOf(entry: ConnectorCatalogEntry): ConnectorKind | undefined {
  return KIND_OF_CATEGORY[entry.category];
}

function nameSome(names: readonly string[]): string {
  const [first = "", second = ""] = names;
  if (names.length === 1) return first;
  return names.length === 2 ? `${first} and ${second}` : `${first} and ${names.length - 1} more`;
}
