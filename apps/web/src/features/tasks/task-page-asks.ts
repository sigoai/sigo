import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { TaskRow } from "@sigo/tasks/contract";
import { useLayoutEffect } from "react";

// A Task that is open asks for the review of its result and then leads to the next one (decision 0273), on a page of its
// own and in the panel of a Project alike. Nothing else on the screen asks for a review of the same Workspace then.

const asking = createStore<readonly { readonly workspaceId: string }[]>(() => [], {
  register: true,
});

/** Says it before the first paint, so that no card shows for a moment. */
export function useTaskPageAsks(workspaceId: string, { delivery }: Pick<TaskRow, "delivery">) {
  const hasResult = delivery !== undefined;
  useLayoutEffect(() => {
    if (!hasResult) return;
    const page = { workspaceId };
    asking.setState([...asking.getState(), page], true);
    return () =>
      asking.setState(
        asking.getState().filter((it) => it !== page),
        true,
      );
  }, [workspaceId, hasResult]);
}

export function useDoesTaskPageAsk(workspaceId: string): boolean {
  return useStore(asking, (pages) => pages.some((page) => page.workspaceId === workspaceId));
}
