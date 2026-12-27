import type { ConnectionVm, ConnectorsVm } from "sigo-native";

// What native Settings says about Connectors (Decision 0218). Rust lists the rows
// (`crates/sigo-environment-client/src/connectors.rs`); the words and the dates are here.

type ConnectionLevel = ConnectionVm["uses"][number]["level"];
/** `offline`: the computer cannot be reached, which wins over what it said last. */
export type ConnectionState = ConnectionVm["state"] | "offline";

/** One sign-in of a computer, as its row says it: `account` has the day in it where it needs one. */
export type ConnectionRowData = Readonly<Omit<ConnectionVm, "since">>;

export const STATE_LABELS: Readonly<Record<ConnectionState, string>> = {
  connected: "Connected",
  expired: "Sign-in expired",
  unreviewed: "Not reviewed",
  changed: "Changed",
  offline: "Computer offline",
};

export const LEVEL_LABELS: Readonly<Record<ConnectionLevel, string>> = {
  read: "Read only",
  write: "Read and write",
};

export function connectionState(row: ConnectionRowData, offline: boolean): ConnectionState {
  return offline ? "offline" : row.state;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** Two sign-ins of one account are told apart by the day they were made. */
function accountOf(account: string, since: ConnectionVm["since"]): string {
  if (typeof since !== "number") return account;
  const date = new Date(since);
  const day = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return account ? `${account}, since ${day}` : `Since ${day}`;
}

/** The rows of a computer, in the order that native gives them. */
export function connectionRows({ connections }: ConnectorsVm): readonly ConnectionRowData[] {
  return connections.map(({ since, ...row }) => ({
    ...row,
    account: accountOf(row.account, since),
  }));
}

/** The same row with its Bots by name, as grants come in an order that says nothing. */
export function withUsesByName(
  row: ConnectionRowData,
  nameOf: (botId: string) => string | undefined,
): ConnectionRowData {
  const uses = [...row.uses].sort((a, b) => compare(nameOf(a.botId) ?? "", nameOf(b.botId) ?? ""));
  return { ...row, uses };
}

export function disconnectText(row: ConnectionRowData, computer: string): string {
  const signIn = row.account ? `The sign-in for ${row.account}` : "The sign-in";
  const what = row.addedByUrl
    ? `Its address, its tools and its token are deleted from ${computer}.`
    : `${signIn} is deleted from ${computer}, and ${row.name} is asked to end it.`;
  if (row.uses.length === 0) return `${what} No Bot uses it.`;
  const again = row.addedByUrl ? "you add it by URL" : "you sign in again";
  return `${what} To use it again, ${again}. These Bots lose it:`;
}
