import type { VersionedLayout } from "@sigo/layout/contract";
import type { Bindings } from "@sigo/terminal-engine/bindings";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { closeNoticeStore } from "../shell/close-notice.tsx";
import { CoreLayout, type CoreLayoutState } from "./core-layout.ts";

// One `CoreLayout` for each core, as long as the page keeps its access to the computer: what can be
// undone and which tab was in front outlive the page of a Space. A reload forgets both.

const layouts = new WeakMap<EnvironmentClient, Map<string, CoreLayout>>();

function showNotice(layout: CoreLayout, environmentId: string, coreId: string) {
  return ({ notice }: CoreLayoutState, before: CoreLayoutState) => {
    if (notice?.seq === before.notice?.seq) return;
    const { notice: shown } = closeNoticeStore.getState();
    if (!notice) {
      // Another core may have shown its own notice since.
      if (shown?.environmentId === environmentId && shown.coreId === coreId)
        closeNoticeStore.setState({ notice: undefined });
      return;
    }
    const { text, detail, variant, canUndo } = notice;
    closeNoticeStore.setState({
      notice: {
        environmentId,
        coreId,
        text,
        detail,
        failed: variant === "failed" || variant === "stuck",
        undo: canUndo ? layout.undo : undefined,
        hold: layout.holdNotice,
      },
    });
  };
}

export function coreLayoutOf(
  client: EnvironmentClient,
  coreId: string,
  bindings: Bindings,
  watched: VersionedLayout,
): CoreLayout {
  let ofClient = layouts.get(client);
  if (!ofClient) layouts.set(client, (ofClient = new Map()));
  const existing = ofClient.get(coreId);
  if (existing) return existing;
  const { environmentId } = client.target;
  const layout = new CoreLayout({
    environmentId,
    coreId,
    rpc: client.rpc,
    scene: new bindings.LayoutScene(),
    signal: client.access?.signal,
  });
  layout.follow(watched);
  layout.store.subscribe(showNotice(layout, environmentId, coreId));
  ofClient.set(coreId, layout);
  return layout;
}
