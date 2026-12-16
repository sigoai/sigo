import type { Page } from "@playwright/test";

import type { BotApiTransport } from "../../contexts/bots/src/client.ts";
import { callProtoBotRoute } from "../../contexts/bots/src/client/proto-bots.ts";
import {
  callProtoModelAccessRoute,
  PROTO_MODEL_ACCESS_PATHS,
} from "../../contexts/model-access/src/client/proto-model-access.ts";
import { getProtoInbox } from "../../contexts/terminals/src/client/proto-inbox.ts";
import type { InboxEntry, TerminalReference } from "../../contexts/terminals/src/contract.ts";
import { connectProtoLocalDaemon, type ProtoLocalDaemonClient } from "./proto-backend/index.ts";

// Node-side access to the Host daemon a Desktop under test uses: typed Protobuf RPCs over the same
// Local owner Unix socket. Desktop pages have no `/api/*` endpoint of their own (ADR-0083).

/** Runs typed calls on a short-lived Local owner connection. */
export async function withLocalDaemon<T>(
  stateDirectory: string,
  run: (client: ProtoLocalDaemonClient) => Promise<T>,
): Promise<T> {
  const client = await connectProtoLocalDaemon(stateDirectory);
  try {
    return await run(client);
  } finally {
    client.close();
  }
}

/** The process serving a state directory, or undefined while none answers. */
export function readServingHolder(
  stateDirectory: string,
): Promise<{ host: string; pid: number } | undefined> {
  return withLocalDaemon(stateDirectory, async (client) => {
    const { daemon } = await client.status({ deadlineMs: 1_500 });
    return daemon && { host: daemon.host, pid: daemon.pid };
  }).catch(() => undefined);
}

/** Finds a terminal by address in the Host daemon's catalog; undefined until its core is connected. */
export function findLocalTerminal(
  stateDirectory: string,
  address = "t7",
): Promise<TerminalReference | undefined> {
  return withLocalDaemon(stateDirectory, async (client) => {
    const { environmentId, targets } = await client.listCatalog({ deadlineMs: 5_000 });
    const core = targets.find(({ terminals }) =>
      terminals.some((terminal) => terminal.address === address),
    );
    return core && { environmentId, coreId: core.id, address };
  });
}

/** Workbench page path of a terminal. */
export function terminalPagePath({ environmentId, coreId, address }: TerminalReference): string {
  return `/computers/${environmentId}/terminals/${coreId}/${address}`;
}

/** Reads the Inbox entry of a terminal. */
export function readLocalInboxEntry(
  stateDirectory: string,
  address = "t7",
): Promise<InboxEntry | undefined> {
  return withLocalDaemon(stateDirectory, async ({ session }) => {
    const { entries } = await getProtoInbox(session, AbortSignal.timeout(5_000));
    return entries.find(({ reference }) => reference.address === address);
  });
}

/** Bot and Model access unary calls as the Local owner. */
export function localBotTransport(stateDirectory: string): BotApiTransport {
  return {
    postJson(path, body, signal = AbortSignal.timeout(15_000)) {
      const call = PROTO_MODEL_ACCESS_PATHS.has(path)
        ? callProtoModelAccessRoute
        : callProtoBotRoute;
      return withLocalDaemon(stateDirectory, ({ rpc }) => call(rpc, path, body, signal));
    },
    openStream() {
      throw new Error("The fixture uses unary Bot requests.");
    },
  };
}

/** Status and body of a request the Desktop page sends to its own `/api/*` paths. */
export function requestWorkbenchApi(page: Page, path: string, body = "{}") {
  return page.evaluate(
    async (request) => {
      const response = await fetch(request.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: request.body,
      });
      return { status: response.status, body: await response.text() };
    },
    { path, body },
  );
}
