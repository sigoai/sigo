import type { LayoutNode } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import type { ReactNode, RefObject } from "react";

import { useWorkbench } from "./workbench-context.ts";

/** Two main-area sections -- Tab bar and Pane area -- placed in the workbench shell grid areas. */
export function WorkbenchAreaFrame({
  panes,
  tabs,
  leading,
  trailing,
  notices,
  children,
}: {
  panes?: RefObject<HTMLDivElement | null>;
  tabs: ReactNode;
  leading: ReactNode;
  /** On-demand conditional indicators at the right end of the Tab bar (decision 0063). */
  trailing: ReactNode;
  notices: ReactNode;
  children: ReactNode;
}) {
  const { host } = useWorkbench();
  return (
    <>
      <section className="workbench-tabs" aria-label="Tab bar">
        {leading}
        {tabs}
        <div className="workbench-tabs-fill" />
        {trailing}
      </section>
      <div className="workbench-panes" ref={panes} data-web={!host || undefined}>
        {notices}
        {children}
      </div>
    </>
  );
}

export function EmptySpacePanel({ spaceId }: { spaceId: string }) {
  return (
    <div className="workbench-tree" data-scene-space={spaceId} data-scene-tab="">
      <p className="workbench-empty">No tabs in this Space yet.</p>
    </div>
  );
}

/** First Pane in the layout tree (depth-first). */
export function firstPane(node: LayoutNode): string {
  if (node.type === "row" || node.type === "column") {
    const [child] = node.children ?? [];
    return child ? firstPane(child) : node.id;
  }
  return node.id;
}

export function spaceEntryTab<Tab extends { id: string }>(
  space: { id: string; tabs: readonly Tab[] },
  remembered: ReadonlyMap<string, string>,
): Tab | undefined {
  return space.tabs.find(({ id }) => id === remembered.get(space.id)) ?? space.tabs[0];
}

const pageVisibility = {
  getState: () => !document.hidden,
  getInitialState: () => true,
  subscribe(change: (next: boolean, previous: boolean) => void) {
    const notify = () => change(!document.hidden, document.hidden);
    document.addEventListener("visibilitychange", notify);
    return () => document.removeEventListener("visibilitychange", notify);
  },
};

/** Page is in the foreground: pages hidden in the background do not count as Pane-visible (do not take control). */
export function usePageVisible() {
  return useStore(pageVisibility, (visible) => visible);
}
