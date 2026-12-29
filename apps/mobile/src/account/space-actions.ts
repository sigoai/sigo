import { readLayout } from "@sigo/layout/client";
import type { QueryClient } from "@tanstack/react-query";

import type { EnvironmentConnection } from "../environment/connection.ts";
import { editLayout } from "./layout-edit.ts";

interface SpaceAddress {
  readonly coreId: string;
  readonly spaceId: string;
}

/** An empty name gives the Space back the name of its folder. */
export async function renameSpace(
  connection: EnvironmentConnection,
  queryClient: QueryClient,
  { coreId, spaceId }: SpaceAddress,
  name: string,
): Promise<void> {
  const { version } = await readLayout(connection.rpc, coreId);
  await editLayout(connection, queryClient, {
    coreId,
    version,
    intent: { kind: "rename", spaceId, name },
  });
}

/** Closes the tabs that are there now, and ends what runs in them. The Space goes with its last tab. */
export async function closeSpace(
  connection: EnvironmentConnection,
  queryClient: QueryClient,
  { coreId, spaceId }: SpaceAddress,
): Promise<void> {
  let { version, value } = await readLayout(connection.rpc, coreId);
  const tabs = value?.spaces.find(({ id }) => id === spaceId)?.tabs ?? [];
  for (const { id: tabId } of tabs) {
    const { snapshot } = await editLayout(connection, queryClient, {
      coreId,
      version,
      intent: { kind: "close-tab", spaceId, tabId, disposition: "end" },
    });
    ({ version, value } = snapshot);
  }
}
