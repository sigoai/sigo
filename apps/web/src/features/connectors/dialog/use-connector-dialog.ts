import type {
  ConnectionView,
  InspectMcpServerResponse,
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

import type { ConnectorsApi } from "../connectors-api.ts";
import { useBrowserSignIn, type BrowserSignIn } from "../use-browser-sign-in.ts";
import { readServerAddress } from "./server-address.ts";
import { atStart, type ConnectorPlace, type SignInTarget } from "./sign-in-target.ts";
import { tokenProblem } from "./token-step.tsx";
import { EMPTY_SERVER, type ServerDraft, type ServerTrouble } from "./url-step.tsx";

/** Where the dialog is. One component draws each. */
export type ConnectorStep =
  | { readonly name: "catalog" }
  /** Signing in on the page of the service. */
  | { readonly name: "browser"; readonly target: SignInTarget }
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
  /** The tools of a new server. */
  | {
      readonly name: "review";
      readonly server: InspectMcpServerResponse;
      readonly draft: ServerDraft;
      readonly problem?: string | undefined;
    }
  /** The tools of a server that changed them; `manifest` comes when the server has answered. */
  | {
      readonly name: "changed";
      readonly row: ConnectionRow;
      readonly manifest?: McpFrozenManifest | undefined;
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
  readonly step: ConnectorStep | undefined;
  readonly browser: BrowserSignIn;
  readonly openCatalog: () => void;
  /** These start at once, so call them while a press is handled. */
  readonly signIn: (target: SignInTarget) => void;
  readonly reconnect: (row: ConnectionRow) => void;
  readonly review: (row: ConnectionRow) => void;
  readonly chooseToken: (target: SignInTarget) => void;
  readonly connectToken: (target: SignInTarget, token: string) => void;
  readonly addByUrl: () => void;
  readonly editServer: (draft: ServerDraft) => void;
  readonly connectServer: () => void;
  readonly allowServer: () => void;
  readonly allowChange: () => void;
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
}: {
  readonly api: ConnectorsApi;
  /** The Bot that the connection is for. Absent in Settings, where nothing is turned on. */
  readonly bot: { readonly id: string; readonly name?: string | undefined } | undefined;
  readonly computerName: string;
  /** Runs after the list was read again and the dialog closed. */
  readonly onMade: (made: MadeConnection) => void;
}): ConnectorDialogFlow {
  const [step, setStep] = useState<ConnectorStep>();
  /** Answers to a step that was left change nothing. */
  const visit = useRef(0);
  const place: ConnectorPlace = { botName: bot?.name, computerName, host: api.host };

  function go(next: ConnectorStep | undefined): () => boolean {
    visit.current += 1;
    const mine = visit.current;
    setStep(next);
    return () => visit.current === mine;
  }

  /** The other account of the connector that the Bot uses, as the list was before. */
  function replacedBy(connection: ConnectionView): BotConnectionRow | undefined {
    if (!api.data || !bot) return undefined;
    return listBotConnections(api.data, bot.id).find(
      (row) =>
        row.level !== "off" &&
        row.connection.id !== connection.id &&
        connectorKeyOf(row.connection) === connectorKeyOf(connection),
    );
  }

  async function finish(connection: ConnectionView, current: () => boolean) {
    const replaced = replacedBy(connection);
    await api.refresh();
    if (!current()) return;
    close();
    onMade({ connection, replaced });
  }

  const browser = useBrowserSignIn({
    rpc: api.rpc,
    host: api.host,
    onConnected: ({ connection }, seen) => {
      const mine = visit.current;
      void finish(connection, () => seen && visit.current === mine);
    },
  });

  function close() {
    browser.stop();
    go(undefined);
  }

  function signIn(target: SignInTarget) {
    if (target.entry.signIn[0] !== "oauth") {
      go({ name: "token", target });
      return;
    }
    go({ name: "browser", target });
    browser.start({
      service: api.service,
      environmentId: api.environmentId,
      botId: bot?.id,
      connectorId: target.entry.id,
      name: target.entry.name,
      reconnectConnectionId: target.reconnect?.connection.id,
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
        onSuccess: ({ connection }) => void finish(connection, current),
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
    go({
      name: "url",
      draft: { address, signIn: "token", token: "" },
      trouble: {},
      reconnect: row,
    });
  }

  function connectServer() {
    if (step?.name !== "url") return;
    const { draft, reconnect: again } = step;
    const address = readServerAddress(draft.address);
    if (address.kind !== "url") {
      go({ ...step, trouble: { address: ADDRESS_TROUBLE[address.kind] } });
      return;
    }
    const asked = { ...draft, address: address.url };
    const current = go({ ...step, draft: asked, trouble: {} });
    api.inspectMcp.mutate(
      { serverUrl: address.url, ...bearerOf(asked) },
      {
        onSuccess(server) {
          if (!current()) return;
          if (server.tools.length === 0) {
            const trouble = { address: "This server offers no tools, so there is nothing to use." };
            go({ ...step, draft: asked, trouble });
          } else if (again?.connection.mcpManifest?.manifestHash === server.manifestHash) {
            // The owner has read these tools before.
            saveServer(server, asked, () => go({ name: "review", server, draft: asked }));
          } else {
            go({ name: "review", server, draft: asked });
          }
        },
        onError(error) {
          if (current()) go({ ...step, ...serverTrouble(error, asked, computerName) });
        },
      },
    );
  }

  function saveServer(
    server: InspectMcpServerResponse,
    draft: ServerDraft,
    onProblem: (error: unknown) => void,
  ) {
    const mine = visit.current;
    const current = () => visit.current === mine;
    api.saveMcp.mutate(
      {
        serverUrl: server.serverUrl,
        serverName: server.serverName,
        expectedManifestHash: server.manifestHash,
        ...bearerOf(draft),
        ...(bot && { botId: bot.id }),
      },
      {
        onSuccess: ({ connection }) => void finish(connection, current),
        onError(error) {
          if (current()) onProblem(error);
        },
      },
    );
  }

  function allowServer() {
    if (step?.name !== "review") return;
    const { server, draft } = step;
    const current = go({ name: "review", server, draft });
    saveServer(server, draft, (error) => {
      if (!changedWhileReading(error)) {
        go({ ...step, problem: notSaved(computerName) });
        return;
      }
      api.inspectMcp.mutate(
        { serverUrl: server.serverUrl, ...bearerOf(draft) },
        {
          onSuccess(next) {
            if (current()) go({ name: "review", server: next, draft, problem: CHANGED_MEANWHILE });
          },
          onError() {
            if (current()) go({ ...step, problem: notSaved(computerName) });
          },
        },
      );
    });
  }

  /** Asks the server first: what is stored may be out of date, or the server took it back. */
  function review(row: ConnectionRow, problem?: string) {
    const current = go({ name: "changed", row, problem });
    api.refreshMcp.mutate(row.connection.id, {
      onSuccess({ manifest, diff }) {
        if (!current()) return;
        if (diff.hasDrift) go({ name: "changed", row, manifest, problem });
        else close();
      },
      onError() {
        if (current())
          go({
            name: "changed",
            row,
            problem: `${row.name} did not answer. Nothing was changed. Try again.`,
          });
      },
    });
  }

  function allowChange() {
    if (step?.name !== "changed") return;
    const { row, manifest } = step;
    const expectedManifestHash = manifest?.liveManifestHash;
    if (expectedManifestHash === undefined) return;
    const current = go({ name: "changed", row, manifest });
    api.approveDrift.mutate(
      { connectionId: row.connection.id, expectedManifestHash },
      {
        onSuccess: ({ connection }) => void finish(connection, current),
        onError(error) {
          if (!current()) return;
          if (changedWhileReading(error)) review(row, CHANGED_MEANWHILE);
          else go({ ...step, problem: notSaved(computerName) });
        },
      },
    );
  }

  return {
    api,
    place,
    step,
    browser,
    openCatalog: () => void go({ name: "catalog" }),
    signIn,
    reconnect,
    review: (row) => review(row),
    chooseToken: (target) => void go({ name: "token", target }),
    connectToken,
    addByUrl: () => void go({ name: "url", draft: EMPTY_SERVER, trouble: {} }),
    editServer: (draft) => {
      if (step?.name === "url") go({ ...step, draft, trouble: keepNeed(step.trouble) });
    },
    connectServer,
    allowServer,
    allowChange,
    clearProblem: () => {
      if (step?.name === "token" && step.problem !== undefined)
        go({ name: "token", target: step.target });
    },
    close,
  };
}

const ADDRESS_TROUBLE = {
  command:
    "This is a command. Sigo connects only to a server with an address that starts with https://.",
  invalid: "This is not an address. It starts with https://.",
} as const;

const CHANGED_MEANWHILE =
  "The server changed its tools while you were reading. These are the ones it has now.";

const notSaved = (computerName: string) =>
  `${atStart(computerName)} could not save this. Nothing was changed. Try again.`;

/** What was wrong is about the text before; that the server needs a token stays true. */
const keepNeed = ({ needsToken }: ServerTrouble): ServerTrouble => ({ needsToken });

const bearerOf = ({ signIn, token }: ServerDraft) =>
  signIn === "token" && token.trim() ? { bearerToken: token.trim() } : {};

const changedWhileReading = (error: unknown) =>
  isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.MANIFEST_CHANGED_DURING_REVIEW;

function serverTrouble(
  error: unknown,
  draft: ServerDraft,
  computerName: string,
): { readonly draft: ServerDraft; readonly trouble: ServerTrouble } {
  const code = isDaemonRpcError(error) ? error.domainCode : undefined;
  if (code === DOMAIN_CODES.AUTH_FAILED) {
    if (draft.signIn === "token")
      return {
        draft,
        trouble: {
          token: "The server did not accept this token. Check that it has not expired.",
        },
      };
    return { draft: { ...draft, signIn: "token" }, trouble: { needsToken: true } };
  }
  if (code === DOMAIN_CODES.INVALID_REQUEST)
    return {
      draft,
      trouble: { address: "Sigo connects only to an address that starts with https://." },
    };
  if (code === DOMAIN_CODES.UPSTREAM_ERROR)
    return {
      draft,
      trouble: {
        address: `No MCP server answers at this address. Check the spelling, and that ${computerName} can reach it. It often ends in /mcp.`,
      },
    };
  return {
    draft,
    trouble: { address: `${atStart(computerName)} did not answer. Wake it, then try again.` },
  };
}
