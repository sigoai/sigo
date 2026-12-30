import { readLayout } from "@sigo/layout/client";
import { layoutIds } from "@sigo/layout/contract";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "react-native";

import { getEnvironmentProjectionStore } from "../environment/environment-projection-store.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { showComputer } from "../inbox/terminals-space-store.ts";
import { editLayout, layoutEditErrorMessage, randomCreationId } from "./layout-edit.ts";
import type { OpenedSpaceTarget } from "./space-target.ts";
import type { Computer } from "./use-computers.ts";

type SpaceHost = Pick<Computer, "id" | "name">;

/** This phone has not opened the computer yet, for example because it still waits for approval. */
class ComputerNotOpen extends Error {}

async function createSpace(
  service: URL,
  queryClient: QueryClient,
  computer: SpaceHost,
): Promise<OpenedSpaceTarget> {
  const connection = relayConnectionFor(service, computer.id);
  const cores = getEnvironmentProjectionStore(connection).getSnapshot().projection?.directory.cores;
  const core = cores?.find(({ machine }) => !machine);
  if (!core) throw new ComputerNotOpen();
  const { version } = await readLayout(connection.rpc, core.coreId);
  const id = randomCreationId();
  const { spaceId } = layoutIds({ id });
  const { snapshot } = await editLayout(connection, queryClient, {
    coreId: core.coreId,
    version,
    intent: {
      kind: "create-terminal",
      id,
      placement: { kind: "space" },
      run: { kind: "shell" },
      worktree: null,
    },
  });
  return {
    environmentId: computer.id,
    computerName: computer.name,
    coreId: core.coreId,
    spaceId,
    spaceName: snapshot.value?.spaces.find((space) => space.id === spaceId)?.name || "New Space",
  };
}

/** Makes a Space with a terminal in the home folder, as on the desktop, and goes to it. */
export function useNewSpace(service: URL, onOpen: (target: OpenedSpaceTarget) => void) {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  function create(computer: SpaceHost) {
    if (creating) return;
    setCreating(true);
    createSpace(service, queryClient, computer)
      .then(onOpen, (error: unknown) => {
        const closed = error instanceof ComputerNotOpen;
        Alert.alert(
          "No new Space yet",
          closed
            ? `This phone was not connected to ${computer.name}. It connects now. Try again once its Spaces show.`
            : layoutEditErrorMessage(error, "Space"),
          // Showing the computer is what connects to it, or asks it for access.
          closed ? [{ text: "OK", onPress: () => showComputer(computer.id) }] : undefined,
        );
      })
      .finally(() => setCreating(false));
  }
  return { creating, create };
}
