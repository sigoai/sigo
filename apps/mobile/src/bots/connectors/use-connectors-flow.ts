import {
  ChangeUnconfirmed,
  addServerErrorText,
  allowServerTools,
  listBotConnections,
  otherInUse,
  readServerTools,
  tokenProblem,
  useBrowserSignIn,
  type BotConnectionRow,
  type BotConnectors,
  type BrowserSignIn,
  type BrowserSignInRequest,
  type ConnectionGrantLevel,
  type ConnectionView,
  type McpFrozenManifest,
} from "@sigo/connectors/headless";
import { DOMAIN_CODES, isDaemonRpcError, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";

import {
  closeServicePage,
  signInRequestOf,
  SYSTEM_BROWSER,
  type SignInRow,
} from "./sign-in-browser.ts";

/** Which page the sheet shows. */
export type ConnectorsStep =
  | { readonly name: "list" }
  | { readonly name: "connection"; readonly id: string }
  /** The tools of a server that wait for the owner. */
  | {
      readonly name: "review";
      readonly connection: ConnectionView;
      /** Absent until the server has said what it has now. */
      readonly manifest?: McpFrozenManifest | undefined;
      readonly problem?: string | undefined;
    }
  /** Signing in again: on the page of the service, with a code for it, or with a token. */
  | { readonly name: "browser"; readonly row: BotConnectionRow }
  | { readonly name: "code"; readonly row: SignInRow }
  | {
      readonly name: "token";
      readonly row: SignInRow;
      readonly pending?: boolean;
      readonly problem?: string | undefined;
    };

/** The one thing that a card of the conversation opened the sheet for. */
export type ConnectorsStart = Extract<ConnectorsStep, { name: "code" | "token" | "review" }>;

/** What has just happened. It lies over the end of the sheet for a moment. */
export interface ConnectorsNotice {
  readonly text: string;
  /** The level that a connection had before. */
  readonly undo?: { readonly id: string; readonly level: ConnectionGrantLevel } | undefined;
}

/** A change that the computer did not keep, as far as anybody knows. */
export interface UnsavedChange {
  readonly id: string;
  /** What was asked for. The row has gone back to what it was. */
  readonly level: ConnectionGrantLevel;
  /** The computer may have kept it all the same. */
  readonly unsure: boolean;
}

export interface ConnectorsFlow {
  readonly step: ConnectorsStep;
  /** Undefined until the computer has answered once. */
  readonly rows: readonly BotConnectionRow[] | undefined;
  /** Connections whose change the computer has not confirmed yet. */
  readonly turningOn: ReadonlySet<string>;
  readonly turningOff: ReadonlySet<string>;
  readonly notSaved: UnsavedChange | undefined;
  readonly notice: ConnectorsNotice | undefined;
  readonly undo: () => void;
  readonly browser: BrowserSignIn<BrowserSignInRequest>;
  readonly allowing: boolean;
  readonly backToList: () => void;
  readonly openRow: (row: BotConnectionRow) => void;
  readonly turnOn: (row: BotConnectionRow) => void;
  readonly turnOff: (row: BotConnectionRow) => void;
  readonly changeLevel: (row: BotConnectionRow, level: ConnectionGrantLevel) => void;
  readonly reconnect: (row: BotConnectionRow) => void;
  readonly signedIn: (connection: ConnectionView) => void;
  readonly chooseToken: (row: SignInRow) => void;
  readonly connectToken: (row: SignInRow, token: string) => void;
  readonly review: (connection: ConnectionView) => void;
  readonly allowTools: () => void;
}

const NOTICE_MS = 5_000;
/** A row that changed its group moved others under the finger. */
const SETTLE_MS = 600;
const LIST: ConnectorsStep = { name: "list" };

/** What somebody does in the Connectors sheet of one Bot. The computer keeps every answer. */
export function useConnectorsFlow({
  api,
  rpc,
  bot,
  computerName,
  start,
  onStarted,
}: {
  readonly api: BotConnectors;
  readonly rpc: DaemonRpcClient;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  readonly start?: ConnectorsStart | undefined;
  /** Runs when what the sheet was opened for is done. */
  readonly onStarted?: (() => void) | undefined;
}): ConnectorsFlow {
  const [step, setStep] = useState<ConnectorsStep>(start ?? LIST);
  /** The levels that rows show until the computer has confirmed the change. */
  const [held, setHeld] = useState<ReadonlyMap<string, ConnectionGrantLevel>>(new Map());
  const [changing, setChanging] = useState<ReadonlySet<string>>(new Set());
  const [notSaved, setNotSaved] = useState<UnsavedChange>();
  const [notice, setNotice] = useState<ConnectorsNotice>();
  /** Answers to a page that was left change nothing. */
  const visit = useRef(0);
  const settledAt = useRef(0);

  const rows =
    api.data &&
    listBotConnections(api.data, bot.id).map((row) =>
      Object.assign(row, { level: held.get(row.connection.id) ?? row.level }),
    );

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(undefined), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  function go(next: ConnectorsStep): () => boolean {
    visit.current += 1;
    const mine = visit.current;
    setStep(next);
    return () => visit.current === mine;
  }

  function stillHere(): () => boolean {
    const mine = visit.current;
    return () => visit.current === mine;
  }

  function say(text: string, undo?: ConnectorsNotice["undo"]) {
    setNotice({ text, undo });
    AccessibilityInfo.announceForAccessibility(text);
  }

  /** Resolves to whether the computer kept it. Rows stay where they are until then. */
  async function save(
    id: string,
    level: ConnectionGrantLevel,
    shown: ReadonlyMap<string, ConnectionGrantLevel>,
  ): Promise<boolean> {
    setNotSaved(undefined);
    setNotice(undefined);
    setHeld((before) => new Map([...before, ...shown]));
    setChanging((before) => new Set([...before, id]));
    try {
      await api.setGrant.mutateAsync({ connectionId: id, level });
      return true;
    } catch (error) {
      // The list went back by itself; the page says so.
      setNotSaved({ id, level, unsure: error instanceof ChangeUnconfirmed });
      return false;
    } finally {
      setHeld((before) => new Map([...before].filter(([key]) => !shown.has(key))));
      setChanging((before) => new Set([...before].filter((key) => key !== id)));
    }
  }

  const moved = () => {
    settledAt.current = Date.now() + SETTLE_MS;
  };

  /** Turns a connection on at `level`; another account of the service goes off for it. */
  async function setOn(row: BotConnectionRow, level: ConnectionGrantLevel) {
    const other = rows && otherInUse(rows, row.connection);
    const { id } = row.connection;
    const shown = new Map<string, ConnectionGrantLevel>([[id, "off"]]);
    if (other) shown.set(other.connection.id, other.level);
    if (!(await save(id, level, shown))) return;
    moved();
    if (other)
      say(`${bot.name} uses ${row.name} as ${row.account || "the other account"}, now.`, {
        id: other.connection.id,
        level: other.level,
      });
    else say(`${row.name} is on for ${bot.name}.`, { id, level: "off" });
  }

  async function setOff(row: BotConnectionRow) {
    const current = stillHere();
    const { id } = row.connection;
    if (!(await save(id, "off", new Map([[id, row.level]])))) return;
    moved();
    if (current()) go(LIST);
    say(`${row.name} is off for ${bot.name}.`, { id, level: row.level });
  }

  function undo() {
    const { id, level = "off" } = notice?.undo ?? {};
    const row = rows?.find(({ connection }) => connection.id === id);
    if (!row) setNotice(undefined);
    else if (level === "off") void setOff(row);
    else void setOn(row, level);
  }

  /** The service was signed in to. A server that has other tools now still has to show them. */
  async function arrive(connection: ConnectionView, current: () => boolean, text: string) {
    await api.refresh();
    if (!current()) return;
    if (connection.status === "active" && start) {
      onStarted?.();
    } else if (connection.status === "active") {
      go(LIST);
      say(text);
    } else {
      void read(connection);
    }
  }

  const connectedAgain = (connection: ConnectionView) => {
    const row = rows?.find((item) => item.connection.id === connection.id);
    return `${row?.name ?? connection.displayName} is connected again.`;
  };

  const browser = useBrowserSignIn<BrowserSignInRequest>({
    rpc,
    browser: SYSTEM_BROWSER,
    onConnected(connection, seen) {
      const current = stillHere();
      void arrive(connection, () => seen && current(), connectedAgain(connection));
    },
  });

  function reconnect(row: BotConnectionRow) {
    setNotice(undefined);
    const request = signInRequestOf(row, bot.id);
    if (!request) {
      go({ name: row.entry?.signIn[0] === "device_code" ? "code" : "token", row });
      return;
    }
    go({ name: "browser", row });
    browser.start(request);
  }

  async function connectToken(row: SignInRow, token: string) {
    const current = go({ name: "token", row, pending: true });
    try {
      const connection = await signInWithToken(row, token);
      if (connection) await arrive(connection, current, connectedAgain(connection));
    } catch (error) {
      if (!current()) return;
      const rejected = isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.AUTH_FAILED;
      const problem =
        row.entry || rejected
          ? tokenProblem(error, row.name, computerName)
          : addServerErrorText(error);
      go({ name: "token", row, problem });
    }
  }

  async function signInWithToken(
    row: SignInRow,
    token: string,
  ): Promise<ConnectionView | undefined> {
    if (row.entry) {
      const answer = await api.connectToken.mutateAsync({
        connectorId: row.entry.id,
        token,
        botId: bot.id,
        reconnectConnectionId: row.connection?.id,
      });
      return answer.connection;
    }
    const serverUrl = row.connection?.serverUrl;
    if (serverUrl === undefined) return undefined;
    const signIn = { method: "token", token } as const;
    const answer = await api.addMcp.mutateAsync({ serverUrl, signIn });
    return answer.outcome === "added" ? answer.connection : undefined;
  }

  async function read(connection: ConnectionView, problem?: string) {
    setNotice(undefined);
    const current = go({ name: "review", connection, problem });
    const answer = await readServerTools(api, connection);
    if (!current()) return;
    if (answer.kind === "same") go(LIST);
    else if (answer.kind === "failed") go({ name: "review", connection, problem: answer.text });
    else
      go({
        name: "review",
        connection: answer.connection,
        manifest: answer.manifest,
        problem,
      });
  }

  // The card knows the connection, and only its server knows the tools.
  const readStart = useEffectEvent(() => {
    if (start?.name === "review") void read(start.connection);
  });
  useEffect(() => readStart(), []);

  async function allowTools() {
    if (step.name !== "review") return;
    const { connection, manifest } = step;
    const { liveManifestHash } = manifest ?? {};
    if (!manifest || liveManifestHash === undefined) return;
    const current = go({ ...step, problem: undefined });
    const answer = await allowServerTools(api, { ...manifest, liveManifestHash }, computerName);
    if (answer.kind === "allowed") {
      const again = manifest.approvedAt === 0 ? "" : " again";
      const text = `${bot.name} can use ${connection.displayName}${again}.`;
      await arrive(answer.connection, current, text);
    } else if (!current()) {
      return;
    } else if (answer.kind === "changedMeanwhile") {
      await read(connection, answer.text);
    } else {
      go({ ...step, problem: answer.text });
    }
  }

  const changingFrom = (off: boolean) =>
    new Set([...changing].filter((id) => held.has(id) && (held.get(id) === "off") === off));

  /** False while a row has just moved under the finger. */
  const settled = () => Date.now() >= settledAt.current;

  return {
    step,
    rows,
    turningOn: changingFrom(true),
    turningOff: changingFrom(false),
    notSaved,
    notice,
    undo,
    browser,
    allowing: api.approveDrift.isPending,
    backToList() {
      browser.stop();
      setNotSaved(undefined);
      go(LIST);
    },
    openRow(row) {
      if (!settled()) return;
      setNotSaved(undefined);
      setNotice(undefined);
      go({ name: "connection", id: row.connection.id });
    },
    turnOn(row) {
      if (settled()) void setOn(row, "write");
    },
    turnOff: (row) => void setOff(row),
    changeLevel: (row, level) => void save(row.connection.id, level, new Map()),
    reconnect(row) {
      if (settled()) reconnect(row);
    },
    signedIn(connection) {
      closeServicePage();
      void arrive(connection, stillHere(), connectedAgain(connection));
    },
    chooseToken: (row) => void go({ name: "token", row }),
    connectToken: (row, token) => void connectToken(row, token),
    review(connection) {
      if (settled()) void read(connection);
    },
    allowTools: () => void allowTools(),
  };
}
