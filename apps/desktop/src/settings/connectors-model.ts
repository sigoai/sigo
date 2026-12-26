import { isJsonRecord, parseJsonRecord } from "../platform/json-record.ts";

// What native Settings reads about Connectors (ADR-0107, Decision 0209). The Web client has the same
// rules in `contexts/connectors/src/headless`.

// oxlint-disable-next-line sigo/derive-from-schema -- Desktop TSX imports no context package (coding-standards, Desktop on NSH); native Rust hands over this JSON
export type ConnectionStatus = "active" | "unreviewed" | "changed" | "reauth_required";
// oxlint-disable-next-line sigo/derive-from-schema -- Desktop TSX imports no context package (coding-standards, Desktop on NSH); native Rust hands over this JSON
export type ConnectionLevel = "read" | "write";
export type ConnectionState = "connected" | "expired" | "unreviewed" | "changed" | "offline";

/** One sign-in of a computer, as its row says it. */
export interface ConnectionRowData {
  readonly id: string;
  /** The service, or the name of a server that was added by URL. */
  readonly name: string;
  readonly mark: string | undefined;
  /** Whose account it is. Empty where the service has not said it and there is only one. */
  readonly account: string;
  readonly status: ConnectionStatus;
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

const STATES: Readonly<Record<ConnectionStatus, ConnectionState>> = {
  active: "connected",
  unreviewed: "unreviewed",
  changed: "changed",
  reauth_required: "expired",
};

export function connectionState(row: ConnectionRowData, offline: boolean): ConnectionState {
  return offline ? "offline" : STATES[row.status];
}

type JsonRecord = Readonly<Record<string, unknown>>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const records = (value: unknown): readonly JsonRecord[] =>
  Array.isArray(value) ? value.filter(isJsonRecord) : [];
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function hostOf(address: string): string {
  return /^https?:\/\/([^/?#]+)/.exec(address)?.[1] ?? address;
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

function dayOf(ms: number): string {
  const date = new Date(ms);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

function statusOf(value: unknown): ConnectionStatus | undefined {
  switch (value) {
    case "active":
    case "unreviewed":
    case "changed":
    case "reauth_required":
      return value;
    default:
      return undefined;
  }
}

/** The rows of a computer: services as its catalog lists them, then added servers by name. */
export function parseConnections(raw: string): readonly ConnectionRowData[] {
  const data = parseJsonRecord(raw);
  const catalog = records(data["catalog"]);
  const connections = records(data["connections"]);
  const grants = records(data["grants"]);
  return connections
    .flatMap((item) => {
      const status = statusOf(item["status"]);
      // A state from a newer computer has no words here.
      if (!status) return [];
      const id = text(item["id"]);
      const addedByUrl = item["kind"] === "owner_added";
      const found = addedByUrl
        ? -1
        : catalog.findIndex((entry) => entry["id"] === item["connectorId"]);
      const entry = catalog[found];
      const row: ConnectionRowData = {
        id,
        name: text(entry?.["name"]) || text(item["displayName"]),
        mark: text(entry?.["mark"]) || undefined,
        account: accountOf(item, connections, addedByUrl),
        status,
        accessUrl: text(entry?.["accessUrl"]) || undefined,
        addedByUrl,
        canSignIn: entry !== undefined || text(item["serverUrl"]) !== "",
        uses: grants.flatMap((grant) => {
          const level = grant["level"];
          return grant["connectionId"] === id && (level === "read" || level === "write")
            ? [{ botId: text(grant["botId"]), level }]
            : [];
        }),
      };
      return [{ row, index: found < 0 ? catalog.length : found }];
    })
    .sort(
      (a, b) => a.index - b.index || compare(a.row.name, b.row.name) || compare(a.row.id, b.row.id),
    )
    .map(({ row }) => row);
}

/** The same row with its Bots by name, as grants come in an order that says nothing. */
export function withUsesByName(
  row: ConnectionRowData,
  nameOf: (botId: string) => string | undefined,
): ConnectionRowData {
  const uses = [...row.uses].sort((a, b) => compare(nameOf(a.botId) ?? "", nameOf(b.botId) ?? ""));
  return { ...row, uses };
}

/** Two sign-ins of one account are told apart by the day they were made. */
function accountOf(item: JsonRecord, all: readonly JsonRecord[], addedByUrl: boolean): string {
  if (addedByUrl) return hostOf(text(item["serverUrl"]));
  const account = text(item["account"]);
  const twins = all.filter(
    (other) => other["connectorId"] === item["connectorId"] && text(other["account"]) === account,
  );
  const since = item["authorizedAt"];
  if (twins.length < 2 || typeof since !== "number") return account;
  return account ? `${account}, since ${dayOf(since)}` : `Since ${dayOf(since)}`;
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
