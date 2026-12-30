import { readLayout } from "@sigo/layout/client";
import { layoutIds, nodeTerminals, type AgentPreset } from "@sigo/layout/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { QueryClient } from "@tanstack/react-query";

import { editLayout, randomCreationId } from "../account/layout-edit.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import type { ComposePlace } from "./compose-places.ts";

/** `shell`: only a terminal. */
export type ComposeAgent = AgentPreset | "shell";

/** Opens a terminal with the agent in it: a new tab in the folder of the Space, or the first Space of a computer. */
export async function startTerminal(
  connection: EnvironmentConnection,
  queryClient: QueryClient,
  { environmentId, coreId, spaceId }: ComposePlace,
  agent: ComposeAgent,
): Promise<TerminalReference> {
  const { version, value } = await readLayout(connection.rpc, coreId);
  const tabs = value?.spaces.find(({ id }) => id === spaceId)?.tabs ?? [];
  const id = randomCreationId();
  const { snapshot } = await editLayout(connection, queryClient, {
    coreId,
    version,
    intent: {
      kind: "create-terminal",
      id,
      placement: spaceId
        ? {
            kind: "tab-current-directory",
            spaceId,
            terminal: tabs.map(({ root }) => nodeTerminals(root)[0]).find(Boolean) ?? null,
          }
        : { kind: "space" },
      run: agent === "shell" ? { kind: "shell" } : { kind: "agent-preset", preset: agent },
      // The computer takes the folder of the Space, and refuses one that is named beside it.
      worktree: null,
    },
  });
  const { tabId } = layoutIds({ id });
  const made = snapshot.value?.spaces
    .flatMap(({ tabs: all }) => all)
    .find((tab) => tab.id === tabId);
  const terminalId = made && nodeTerminals(made.root)[0];
  if (!terminalId) throw new Error("The new terminal is not in the layout.");
  return { environmentId, coreId, terminalId };
}
