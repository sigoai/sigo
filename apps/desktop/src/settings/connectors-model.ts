import { isJsonRecord, parseJsonRecord } from "../platform/json-record.ts";

// What native Settings says about Connectors (Decision 0209). Rust lists the rows
// (`crates/sigo-environment-client/src/connectors.rs`); the words and the dates are here.

// oxlint-disable-next-line sigo/derive-from-schema -- Desktop TSX imports no context package (coding-standards, Desktop on NSH); native Rust hands over this JSON
export type ConnectionLevel = "read" | "write";
/** `offline`: the computer cannot be reached, which wins over what it said last. */
export type ConnectionState = "connected" | "expired" | "unreviewed" | "changed" | "offline";

/** One sign-in of a computer, as its row says it. */
export interface ConnectionRowData {
  readonly id: string;
  /** The service, or the name of a server that was added by URL. */
  readonly name: string;
  readonly mark: string | undefined;
  /** Whose account it is, or the host of an added server. */
  readonly account: string;
  readonly state: Exclude<ConnectionState, "offline">;
  /** The page of the service where the owner chooses repositories. */
  readonly accessUrl: string | undefined;
  readonly addedByUrl: boolean;
  /** Something is there to sign in with: this version lists the service, or it has an address. */
  readonly canSignIn: boolean;
  readonly uses: readonly { readonly botId: string; readonly level: ConnectionLevel }[];
}

export interface ManualRevocationData {
  readonly message: string;
  readonly url: string | undefined;
}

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

type JsonRecord = Readonly<Record<string, unknown>>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const records = (value: unknown): readonly JsonRecord[] =>
  Array.isArray(value) ? value.filter(isJsonRecord) : [];
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** Two sign-ins of one account are told apart by the day they were made. */
function accountOf(account: string, since: unknown): string {
  if (typeof since !== "number") return account;
  const date = new Date(since);
  const day = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return account ? `${account}, since ${day}` : `Since ${day}`;
}

function stateOf(value: unknown): ConnectionRowData["state"] | undefined {
  switch (value) {
    case "connected":
    case "expired":
    case "unreviewed":
    case "changed":
      return value;
    default:
      return undefined;
  }
}

/** The rows of a computer, in the order that native gives them. */
export function parseConnections(raw: string): readonly ConnectionRowData[] {
  return records(parseJsonRecord(raw)["connections"]).flatMap((item) => {
    const state = stateOf(item["state"]);
    if (!state) return [];
    return [
      {
        id: text(item["id"]),
        name: text(item["name"]),
        mark: text(item["mark"]) || undefined,
        account: accountOf(text(item["account"]), item["since"]),
        state,
        accessUrl: text(item["accessUrl"]) || undefined,
        addedByUrl: item["addedByUrl"] === true,
        canSignIn: item["canSignIn"] === true,
        uses: records(item["uses"]).flatMap(({ botId, level }) =>
          level === "read" || level === "write" ? [{ botId: text(botId), level }] : [],
        ),
      },
    ];
  });
}

/** The same row with its Bots by name, as grants come in an order that says nothing. */
export function withUsesByName(
  row: ConnectionRowData,
  nameOf: (botId: string) => string | undefined,
): ConnectionRowData {
  const uses = [...row.uses].sort((a, b) => compare(nameOf(a.botId) ?? "", nameOf(b.botId) ?? ""));
  return { ...row, uses };
}

/** What is left to do at the service, if anything is. */
export function parseManualRevocation(raw: string): ManualRevocationData | undefined {
  const manual = parseJsonRecord(raw)["manualRevocation"];
  if (!isJsonRecord(manual) || !text(manual["message"])) return undefined;
  return { message: text(manual["message"]), url: text(manual["url"]) || undefined };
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
