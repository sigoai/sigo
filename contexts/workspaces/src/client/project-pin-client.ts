import type { z } from "zod";

import {
  accountPinnedProjectsSchema,
  PROJECT_PINS_COLLECTION,
  PROJECT_PINS_PATH,
  SET_PROJECT_PIN_MUTATION,
  setProjectPinInputSchema,
  setProjectPinResultSchema,
} from "../project-pin-contract.ts";
import { projectPinsCollectionDescriptor } from "./workspace-content-collections.ts";
import type { WorkspaceSyncSession } from "./workspace-sync-client.ts";

export async function setProjectPinned(
  session: WorkspaceSyncSession,
  projectId: string,
  pinned: boolean,
  onQueued?: () => void,
): Promise<boolean> {
  const payload = setProjectPinInputSchema.parse({ projectId, pinned });
  const collection = PROJECT_PINS_COLLECTION;
  const optimistic = pinned
    ? [{ collection, op: "upsert" as const, item: { projectId, id: crypto.randomUUID() } }]
    : session
        .getCollection(projectPinsCollectionDescriptor)
        .list()
        .filter((pin) => pin.projectId === projectId)
        .map(({ id }) => ({ collection, op: "delete" as const, id }));
  const { result } = await session.mutate({
    mutationId: crypto.randomUUID(),
    type: SET_PROJECT_PIN_MUTATION,
    onQueued,
    payload,
    optimistic,
  });
  return setProjectPinResultSchema.parse(result).pinned;
}

export async function fetchPinnedProjects(
  transport: { origin: string; fetch: (request: Request) => Promise<Response> },
  signal: AbortSignal,
): Promise<z.infer<typeof accountPinnedProjectsSchema>> {
  const response = await transport.fetch(
    new Request(new URL(PROJECT_PINS_PATH, transport.origin), {
      signal,
      redirect: "error",
    }),
  );
  if (!response.ok) throw new Error("Could not load pinned Projects. Try again.");
  return accountPinnedProjectsSchema.parse(await response.json());
}
