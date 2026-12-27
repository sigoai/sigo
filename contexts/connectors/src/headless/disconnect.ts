import type {
  ConnectionGrantLevel,
  ListConnectorsResponse,
  ManualRevocation,
} from "../contract.ts";
import type { ConnectionRow } from "./connection-list.ts";

// The Connectors page of Settings: who uses a sign-in, and what ending it says (decision 0218).

/** A Bot that uses a connection, and what it may do. */
export interface ConnectionUse {
  readonly botId: string;
  readonly level: Exclude<ConnectionGrantLevel, "off">;
}

/** The Bots that use a connection. */
export function listConnectionUses(
  data: ListConnectorsResponse,
  connectionId: string,
): readonly ConnectionUse[] {
  return data.grants.flatMap(({ botId, connectionId: id, level }) =>
    id === connectionId && level !== "off" ? [{ botId, level }] : [],
  );
}

/** The question before `Disconnect`. The Bots that lose the connection are listed under it. */
export function disconnectQuestion(
  row: ConnectionRow,
  computerName: string,
  /** How many Bots use it. */
  uses: number,
): { readonly title: string; readonly body: string } {
  const added = row.connection.kind === "owner_added";
  const signIn = row.account ? `The sign-in for ${row.account}` : "The sign-in";
  const what = added
    ? `Its address, its tools and its token are deleted from ${computerName}.`
    : `${signIn} is deleted from ${computerName}, and ${row.name} is asked to end it.`;
  const again = added
    ? "To use it again, you add it by URL."
    : "To use it again, you sign in again.";
  return {
    title: `Disconnect ${row.name}?`,
    body: uses === 0 ? `${what} No Bot uses it.` : `${what} ${again} These Bots lose it:`,
  };
}

/** What is left to do at the service after `Disconnect`. The computer has forgotten the sign-in. */
export function disconnectLeftover(
  name: string,
  computerName: string,
  { message, url }: ManualRevocation,
): { readonly title: string; readonly body: string; readonly url: string | undefined } {
  return {
    title: `${name} is disconnected, with one thing left to do`,
    body: `The sign-in is deleted from ${computerName}. ${message}`,
    url,
  };
}
