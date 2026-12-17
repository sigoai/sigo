import type { LayoutIntent } from "@sigo/layout/contract";

import { beginClose, captureClosed, closedHistory, rememberClosed } from "./closed-history.ts";
import { showClosedNotice } from "./closed-notice.tsx";
import { runShortcut, useShortcutHint } from "./shortcuts.ts";
import type { SubmitLayout } from "./workbench-layout-editing.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";

type CloseIntent = Extract<LayoutIntent, { kind: "close-pane" | "close-tab" }>;

/** Close a Pane or Tab while its programs keep running, remember how to undo it, and say so (Design Decision 0152). */
export function useCloseKeeping(scene: WorkbenchScene, submit: SubmitLayout) {
  const { layout, environmentId, core, stores, desktopBridge } = scene;
  const hint = useShortcutHint("reopen-closed");
  return (intent: CloseIntent, name: string, onClosed?: () => void): false | undefined => {
    const closed = layout.data?.value && captureClosed(layout.data.value, intent);
    const settled = beginClose();
    const started = submit(
      intent,
      () => {
        if (closed) {
          const entry = {
            id: crypto.randomUUID(),
            environmentId,
            coreId: core.coreId,
            kind: intent.kind === "close-tab" ? ("tab" as const) : ("pane" as const),
            name,
            ...closed,
          };
          if (rememberClosed(closedHistory(desktopBridge !== undefined), entry))
            showClosedNotice(entry, { hint, onUndo: () => runShortcut("reopen-closed", stores) });
        }
        settled();
        onClosed?.();
      },
      undefined,
      settled,
    );
    if (started === false) settled();
    return started;
  };
}
