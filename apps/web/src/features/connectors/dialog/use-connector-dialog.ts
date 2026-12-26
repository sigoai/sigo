import type {
  AddedServerLimit,
  ConnectionView,
  McpFrozenManifest,
} from "@sigo/connectors/contract";
import {
  connectorKeyOf,
  listBotConnections,
  type BotConnectionRow,
  type ConnectionRow,
} from "@sigo/connectors/headless";
import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useRef, useState } from "react";

import { signInReturnAddress } from "../connector-sign-in.ts";
import type { ConnectorsApi } from "../connectors-api.ts";
import { useBrowserSignIn, type BrowserSignIn } from "../use-browser-sign-in.ts";
import type { BrowserTarget } from "./browser-step.tsx";
import { serverTrouble } from "./server-trouble.ts";
import { atStart, type ConnectorPlace, type SignInTarget } from "./sign-in-target.ts";
import { tokenProblem } from "./token-step.tsx";
import { EMPTY_SERVER, type ServerDraft, type ServerTrouble } from "./url-step.tsx";

/** Where the dialog is. One component draws each. */
export type ConnectorStep =
  | { readonly name: "catalog" }
  /** Signing in on the page of the service. */
  | {
      readonly name: "browser";
      readonly target: BrowserTarget;
      /** Only for a service that also takes a token. */
      readonly withToken?: SignInTarget | undefined;
    }
  /** Signing in with a code that is entered on a page of the service, on any device. */
  | { readonly name: "code"; readonly target: SignInTarget }
  | {
      readonly name: "token";
      readonly target: SignInTarget;
      readonly problem?: string | undefined;
    }
  | {
      readonly name: "url";
      readonly draft: ServerDraft;
      readonly trouble: ServerTrouble;
      readonly reconnect?: ConnectionRow | undefined;
    }
  /** The plan has no room for another server. */
  | { readonly name: "limit"; readonly limit: AddedServerLimit }
  /** The tools of a server that wait for the owner. */
  | {
      readonly name: "review";
      readonly connection: ConnectionView;
      /** Absent until the server has said what it has now. */
      readonly manifest?: McpFrozenManifest | undefined;
      /** It was added a moment ago, so `Cancel` takes it away again. */
      readonly justAdded: boolean;
      readonly problem?: string | undefined;
    };

/** A connection that the dialog has just made or repaired. */
export interface MadeConnection {
  readonly connection: ConnectionView;
  /** The other account that the Bot used until now. */
  readonly replaced: BotConnectionRow | undefined;
}

export interface ConnectorDialogFlow {
  readonly api: ConnectorsApi;
  readonly place: ConnectorPlace;
  /** The Bot that a new connection is for. */
  readonly botId: string | undefined;
  readonly step: ConnectorStep | undefined;
  readonly browser: BrowserSignIn;
  readonly openCatalog: () => void;
  /** These start at once, so call them while a press is handled. */
  readonly signIn: (target: SignInTarget) => void;
  readonly reconnect: (row: ConnectionRow) => void;
  readonly review: (row: ConnectionRow) => void;
  /** The code was entered, and nothing is left to choose. */
  readonly codeEntered: (connection: ConnectionView) => void;
  readonly chooseToken: (target: SignInTarget) => void;
  readonly connectToken: (target: SignInTarget, token: string) => void;
  readonly addByUrl: () => void;
  readonly editServer: (draft: ServerDraft) => void;
  readonly connectServer: () => void;
  readonly allowTools: () => void;
  /** Asks the server of the review again after it did not answer. */
  readonly askAgain: () => void;
  readonly clearProblem: () => void;
  readonly close: () => void;
}

/**
 * The steps of `Add a connector`, and of `Reconnect` and `Review` for a connection that is there
 * already. The place that shows the rows owns it and draws `ConnectorDialog`.
 */
export function useConnectorDialog({
  api,
  bot,
  computerName,
  onMade,
  onLeft,
}: {
  readonly api: ConnectorsApi;
  /** The Bot that the connection is for. Absent in Settings, where nothing is turned on. */
  readonly bot: { readonly id: string; readonly name?: string | undefined } | undefined;
  readonly computerName: string;
  /** Runs after the list was read again and the dialog closed. */
  readonly onMade: (made: MadeConnection) => void;
  /** Runs whenever the dialog closes, done or not. */
  readonly onLeft?: (() => void) | undefined;
}): ConnectorDialogFlow {
  const [step, setStep] = useState<ConnectorStep>();
  /** Answers to a step that was left change nothing. */
  const visit = useRef(0);
  /** What the Bot used when the dialog began to sign in. The list may name the new one by the end. */
  const usedBefore = useRef<readonly BotConnectionRow[]>([]);
  const place: ConnectorPlace = { botName: bot?.name, computerName, host: api.host };
  const known = (id: string) => api.data?.connections.some((item) => item.id === id) === true;

  function go(next: ConnectorStep | undefined): () => boolean {
    visit.current += 1;
    setStep(next);
    return stillHere();
  }

  function stillHere(): () => boolean {
    const mine = visit.current;
    return () => visit.current === mine;
  }

  function remember() {
    usedBefore.current =
      api.data && bot
        ? listBotConnections(api.data, bot.id).filter((row) => row.level !== "off")
        : [];
  }

  /** The connection is on the computer. A new server still has to show its tools. */
  async function arrive(connection: ConnectionView, current: () => boolean, justAdded = false) {
    if (connection.status === "unreviewed") {
      void api.refresh();
      if (current())
        go({ name: "review", connection, manifest: connection.mcpManifest, justAdded });
      return;
    }
    await api.refresh();
    if (!current()) return;
    const replaced = usedBefore.current.find(
      (row) =>
        row.connection.id !== connection.id &&
        connectorKeyOf(row.connection) === connectorKeyOf(connection),
    );
    leave();
    onMade({ connection, replaced });
  }

  const browser = useBrowserSignIn({
    rpc: api.rpc,
    host: api.host,
    onConnected: (connection, seen) => {
      const current = stillHere();
      void arrive(connection, () => seen && current(), !known(connection.id));
    },
  });

  function leave() {
    browser.stop();
    go(undefined);
    onLeft?.();
  }

  function close() {
    // Nothing of a server stays that nobody wanted after reading its tools.
    if (step?.name === "review" && step.justAdded) api.disconnect.mutate(step.connection.id);
    leave();
  }

  const origin = { service: api.service, environmentId: api.environmentId, botId: bot?.id };

  function signIn(target: SignInTarget) {
    const { entry, reconnect: again } = target;
    remember();
    const [method] = entry.signIn;
    if (method !== "oauth") {
      go({ name: method === "device_code" ? "code" : "token", target });
      return;
    }
    go({
      name: "browser",
      target,
      withToken: entry.signIn.includes("token") ? target : undefined,
    });
    browser.start({
      ...origin,
      connectorId: entry.id,
      name: entry.name,
      reconnectConnectionId: again?.connection.id,
    });
  }

  function connectToken(target: SignInTarget, token: string) {
    const current = go({ name: "token", target });
    api.connectToken.mutate(
      {
        connectorId: target.entry.id,
        token,
        ...(bot && { botId: bot.id }),
        ...(target.reconnect && { reconnectConnectionId: target.reconnect.connection.id }),
      },
      {
        onSuccess: ({ connection }) => void arrive(connection, current),
        onError(error) {
          const problem = tokenProblem(error, target.entry.name, computerName);
          if (current()) go({ name: "token", target, problem });
        },
      },
    );
  }

  function reconnect(row: ConnectionRow) {
    if (row.entry) {
      signIn({ entry: row.entry, reconnect: row });
      return;
    }
    const address = row.connection.serverUrl;
    if (address === undefined) return;
    go({ name: "url", draft: { ...EMPTY_SERVER, address }, trouble: {}, reconnect: row });
  }

  function addByUrl() {
    const limit = api.data?.addedServerLimit;
    if (limit && limit.used >= limit.servers) go({ name: "limit", limit });
    else go({ name: "url", draft: EMPTY_SERVER, trouble: {} });
  }

  function connectServer() {
    if (step?.name !== "url") return;
    const { draft, reconnect: again } = step;
    const serverUrl = draft.address.trim();
    remember();
    const current = go({ ...step, trouble: {} });
    api.addMcp.mutate(
      { serverUrl, signIn: signInOf(draft, api.host) },
      {
        onSuccess(answer) {
          if (answer.outcome === "added") {
            const { connection } = answer;
            void arrive(connection, current, !known(connection.id));
            return;
          }
          if (!current()) return;
          const name = again?.name ?? hostOf(serverUrl);
          go({
            name: "browser",
            target: { entry: { name, mark: undefined }, reconnect: again },
          });
          browser.follow({ ...origin, name, serverUrl }, answer.signIn);
        },
        onError(error) {
          if (!current()) return;
          const limit = api.data?.addedServerLimit;
          if (limit && codeOf(error) === DOMAIN_CODES.LIMIT_EXCEEDED) go({ name: "limit", limit });
          else go({ ...step, ...serverTrouble(error, draft, computerName) });
        },
      },
    );
  }

  /** Asks the server first: what is stored may be out of date, or the server took it back. */
  function read(connection: ConnectionView, justAdded: boolean, problem?: string) {
    const current = go({ name: "review", connection, justAdded, problem });
    api.refreshMcp.mutate(connection.id, {
      onSuccess(answer) {
        if (!current()) return;
        if (answer.manifest.hasDrift)
          go({
            name: "review",
            connection: answer.connection,
            manifest: answer.manifest,
            justAdded,
            problem,
          });
        else leave();
      },
      onError() {
        const text = `${connection.displayName} did not answer. Nothing was changed. Try again.`;
        if (current()) go({ name: "review", connection, justAdded, problem: text });
      },
    });
  }

  function allowTools() {
    if (step?.name !== "review") return;
    const { connection, manifest, justAdded } = step;
    const expectedManifestHash = manifest?.liveManifestHash;
    if (expectedManifestHash === undefined) return;
    const current = go({ ...step, problem: undefined });
    api.approveDrift.mutate(
      { connectionId: connection.id, expectedManifestHash },
      {
        onSuccess: (answer) => void arrive(answer.connection, current),
        onError(error) {
          if (!current()) return;
          if (codeOf(error) === DOMAIN_CODES.MANIFEST_CHANGED_DURING_REVIEW)
            read(connection, justAdded, CHANGED_MEANWHILE);
          else
            go({
              ...step,
              problem: `${atStart(computerName)} could not save this. Nothing was changed. Try again.`,
            });
        },
      },
    );
  }

  return {
    api,
    place,
    botId: bot?.id,
    step,
    browser,
    openCatalog: () => void go({ name: "catalog" }),
    signIn,
    reconnect,
    review: ({ connection }) => {
      remember();
      read(connection, false);
    },
    codeEntered: (connection) => void arrive(connection, stillHere()),
    chooseToken: (target) => void go({ name: "token", target }),
    connectToken,
    addByUrl,
    editServer: (draft) => {
      if (step?.name !== "url") return;
      // What was wrong is about the text before. Why this way to sign in was chosen stays true.
      const signInText = draft.signIn === step.draft.signIn ? step.trouble.signIn : undefined;
      go({ ...step, draft, trouble: { signIn: signInText } });
    },
    connectServer,
    allowTools,
    askAgain: () => {
      if (step?.name === "review") read(step.connection, step.justAdded);
    },
    clearProblem: () => {
      if (step?.name === "token" && step.problem !== undefined)
        go({ name: "token", target: step.target });
    },
    close,
  };
}

const CHANGED_MEANWHILE =
  "The server changed its tools while you were reading. These are the ones it has now.";

function signInOf({ signIn, token }: ServerDraft, host: boolean) {
  switch (signIn) {
    case "discover":
      return { method: "discover", returnTo: signInReturnAddress(host) } as const;
    case "token":
      return { method: "token", token: token.trim() } as const;
    case "none":
      return { method: "none" } as const;
  }
}

/** The host of an address that the Host daemon took, however it was typed. */
function hostOf(address: string): string {
  return address.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0] ?? address;
}

function codeOf(error: unknown): string | undefined {
  return isDaemonRpcError(error) ? error.domainCode : undefined;
}
