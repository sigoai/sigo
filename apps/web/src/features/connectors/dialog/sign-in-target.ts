import type { ConnectorCatalogEntry } from "@sigo/connectors/contract";
import type { BotConnectionRow, ConnectionRow } from "@sigo/connectors/headless";

/** The service that somebody signs in to, and what the sign-in is for. */
export interface SignInTarget {
  readonly entry: ConnectorCatalogEntry;
  /** Signs in again to this connection, which keeps the grants of every Bot. */
  readonly reconnect?: ConnectionRow | undefined;
  /** The account that the Bot uses now; the new one takes its place. */
  readonly inUse?: BotConnectionRow | undefined;
}

/** Who and where, for the words of a step. */
export interface ConnectorPlace {
  /** The Bot that the dialog was opened for. Absent in Settings. */
  readonly botName: string | undefined;
  readonly computerName: string;
  /** Desktop, where a page opens in the system browser. */
  readonly host: boolean;
}

export function whoUses({ botName }: ConnectorPlace): string {
  return botName ?? "your Bots";
}

export function keptOn({ computerName }: ConnectorPlace): string {
  return `The sign-in stays on ${computerName}. Sigo’s servers never see it.`;
}

/** `this computer` at the start of a sentence. */
export function atStart(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}
