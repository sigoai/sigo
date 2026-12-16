import type { TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";

import { requestPaneFocus } from "./pane-requests.ts";
import { useShortcut } from "./shortcuts.ts";
import type { PanePosition } from "./workbench-position.ts";
import { RenameField } from "./workbench-rename-field.tsx";
import { useWorkbenchStores } from "./workbench-stores.tsx";
import type { PaneActions } from "./workbench-tab-panel.tsx";

export function usePaneRename({
  title,
  reference,
  pane,
  actions,
  current,
  available,
  restoreInput,
}: {
  title: string;
  reference: TerminalReference;
  pane: PanePosition;
  actions: PaneActions;
  current: boolean;
  available: boolean;
  restoreInput: boolean;
}) {
  const stores = useWorkbenchStores();
  const [initial, setInitial] = useState<string>();
  const canStart = available && initial === undefined;
  function start() {
    if (!canStart) return false;
    setInitial(title);
  }
  useShortcut("rename-pane", start, {
    registered: current,
    available: canStart,
    targetLabel: title,
    unavailableReason: "Requires an editable terminal pane",
    target: JSON.stringify([
      reference.environmentId,
      reference.coreId,
      pane.spaceId,
      pane.tabId,
      pane.paneId,
    ]),
  });

  function finish(restore: boolean) {
    setInitial(undefined);
    if (restore && restoreInput) requestPaneFocus(stores, { ...reference, ...pane }, true);
  }
  const editor =
    initial === undefined ? undefined : (
      <RenameField
        pane
        label={`Rename pane ${initial}`}
        value={initial}
        onDone={(value, restore) => {
          finish(restore);
          if (value !== initial)
            actions.rename({ kind: "rename-pane", ...pane, name: value.trim() });
        }}
        onCancel={finish}
      />
    );
  return { start, canStart, editor };
}
