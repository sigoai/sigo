import type { Page } from "@playwright/test";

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

/** Finds a terminal by ID in the Host daemon's catalog; undefined until its core is connected. */
export function findLocalTerminal(
  stateDirectory: string,
  terminalId = "t7",
): Promise<TerminalReference | undefined> {
  return withLocalDaemon(stateDirectory, async (client) => {
    const { catalog } = await client.listCatalog({ deadlineMs: 5_000 });
    if (!catalog) return undefined;
    const core = catalog.targets.find(({ terminals }) =>
      terminals.some((terminal) => terminal.terminalId === terminalId),
    );
    return core && { environmentId: catalog.environmentId, coreId: core.id, terminalId };
  });
}

/** Workbench page path of a terminal. */
export function terminalPagePath({ environmentId, coreId, terminalId }: TerminalReference): string {
  return `/computers/${environmentId}/terminals/${coreId}/${terminalId}`;
}

/** Reads the Inbox entry of a terminal. */
export function readLocalInboxEntry(
  stateDirectory: string,
  terminalId = "t7",
): Promise<InboxEntry | undefined> {
  return withLocalDaemon(stateDirectory, async ({ rpc }) => {
    const { entries } = await getProtoInbox(rpc, AbortSignal.timeout(5_000));
    return entries.find(({ reference }) => reference.terminalId === terminalId);
  });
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
