import { isAbsolute } from "node:path";

import {
  createReadOnlyGitRunner,
  CoreRpcError,
  type CoreSession,
  type CoreSessions,
} from "@sigo/environment/server";
import { spacePlace, spaceDisplayName, type LayoutNode } from "@sigo/layout/contract";
import { readLayout } from "@sigo/layout/server";
import { tabLabel } from "@sigo/terminals/contract";
import { listTerminals } from "@sigo/terminals/server";

import type {
  CliWorkbenchCatalog,
  CliWorkbenchOperation,
  CliWorkbenchReply,
} from "./cli-workbench-contract.ts";

type Target = CliWorkbenchCatalog["targets"][number];
type Space = Target["spaces"][number];
type Pane = Space["tabs"][number]["panes"][number];

function terminalPanes(root: LayoutNode, facts: ReadonlyMap<string, string>): Pane[] {
  if (root.type !== "block")
    return root.children?.flatMap((node) => terminalPanes(node, facts)) ?? [];
  const terminalAddress = root.content?.terminal;
  const name = terminalAddress && facts.get(terminalAddress);
  return terminalAddress && name !== undefined
    ? [{ id: root.id, name: root.title || name, terminalAddress }]
    : [];
}

function isAvailable(core: CoreSession): boolean {
  const { machine } = core;
  return (
    !machine ||
    (machine.state === "connected" && machine.targetStatus?.state !== "identity_mismatch")
  );
}

async function listSpaces(
  core: CoreSession,
  terminals: Awaited<ReturnType<typeof listTerminals>>["cores"][number]["terminals"],
  signal: AbortSignal,
  localOwner: boolean,
): Promise<Space[]> {
  const snapshot = await readLayout(core.documents(signal));
  const names = new Map(
    terminals.map(({ address, name, title }) => [address, name || title || address]),
  );
  const directories = new Map(
    terminals.flatMap(({ address, cwd }) => (cwd ? [[address, cwd] as const] : [])),
  );
  const tabTerminals = terminals.map(({ address, title, program }) => ({
    address,
    title: title ?? "",
    program,
  }));
  const checkouts = new Map<string, Promise<string | undefined>>();
  const git = localOwner && core.socketPath ? createReadOnlyGitRunner() : undefined;
  function checkout(cwd: string | null | undefined) {
    if (!git || !cwd || !isAbsolute(cwd)) return;
    let pending = checkouts.get(cwd);
    if (!pending) {
      pending = git
        .run(["rev-parse", "--show-toplevel"], cwd, { signal })
        .then((result) => (result.ok ? result.stdout.replace(/\n$/u, "") : undefined));
      checkouts.set(cwd, pending);
    }
    return pending;
  }

  return Promise.all(
    (snapshot.value?.spaces ?? []).map(async (space, index) => {
      const cwd = spacePlace(space, directories);
      const checkoutDirectory = await checkout(cwd);
      return {
        id: space.id,
        name: spaceDisplayName(space, index, { place: cwd, checkoutPath: checkoutDirectory }),
        checkoutDirectory,
        tabs: space.tabs.map(({ id, name, root }) => {
          const panes = terminalPanes(root, names);
          return {
            id,
            name: tabLabel(
              { name, panes: panes.map(({ terminalAddress }) => terminalAddress) },
              tabTerminals,
            ),
            panes,
          };
        }),
      };
    }),
  );
}

async function workbenchCatalog(
  coreSessions: CoreSessions,
  environmentId: string,
  signal: AbortSignal,
  localOwner: boolean,
): Promise<CliWorkbenchCatalog> {
  const directory = await listTerminals(coreSessions, environmentId, signal, { refresh: true });
  const sessions = new Map((await coreSessions.list(signal)).map((core) => [core.coreId, core]));
  const targets = await Promise.all(
    directory.cores.map(async ({ coreId, machine, terminals }): Promise<Target> => {
      const core = sessions.get(coreId);
      const base = {
        id: coreId,
        ...(machine && { name: machine.name }),
        ...(localOwner && core?.socketPath && { socketPath: core.socketPath }),
        terminals: terminals.map(({ address, name, title, state }) => ({
          address,
          name: name || title || address,
          title: title || name || address,
          state,
        })),
      };
      if (!core || !isAvailable(core)) return { ...base, spaces: [], status: "offline" };
      try {
        return {
          ...base,
          spaces: await listSpaces(core, terminals, signal, localOwner),
          status: "ready",
        };
      } catch (error) {
        if (signal.aborted) throw error;
        return { ...base, spaces: [], status: "layout_unavailable" };
      }
    }),
  );
  return { kind: "catalog", environmentId, name: directory.name, targets };
}

const terminalUnavailable = { kind: "unavailable", reason: "terminal_unavailable" } as const;
const coreUnavailable = { kind: "unavailable", reason: "core_unavailable" } as const;

export async function readCliWorkbench(
  coreSessions: CoreSessions,
  environmentId: string,
  operation: CliWorkbenchOperation,
  signal: AbortSignal,
  localOwner: boolean,
): Promise<CliWorkbenchReply> {
  try {
    if (operation.kind === "catalog")
      return await workbenchCatalog(coreSessions, environmentId, signal, localOwner);
    const { reference } = operation;
    if (reference.environmentId !== environmentId || reference.address.includes("/"))
      return terminalUnavailable;
    const core = await coreSessions.find(reference.coreId, signal);
    if (!core || !isAvailable(core)) return coreUnavailable;
    const text = await core.screen(reference.address, signal, 0);
    return text === undefined ? terminalUnavailable : { kind: "screen", text };
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof CoreRpcError && error.kind === "not_found") return terminalUnavailable;
    return coreUnavailable;
  }
}
