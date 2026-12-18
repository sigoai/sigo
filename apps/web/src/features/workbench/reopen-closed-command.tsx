import { useStore } from "@sigo/state/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { toast } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { computerClient } from "../environment/environment-api.ts";
import {
  closedHistory,
  hasPendingClose,
  pendingClosesSettled,
  retainClosed,
} from "./closed-history.ts";
import { besideSidebar, settleClosedNotice } from "./closed-notice.tsx";
import type { Computer } from "./computers.ts";
import { reopenedMessage, reopenFailure, restoreClosed } from "./reopen-closed.ts";
import { useShortcut } from "./shortcuts.ts";
import { useOpenScene } from "./use-open-scene.ts";
import { useWorkbench } from "./workbench-context.ts";

/** Messages appear where the closed notice does, and a newer one replaces the last. */
const MESSAGE = { id: "reopen-closed", position: "bottom-center" } as const;

/**
 * The window-level `reopen-closed` and `close-window` Commands. They live beside the sidebar, not in a workbench, because
 * undo must work when the close removed the last Space, and for closes on another computer.
 */
export function WindowCloseCommands({
  computers,
  settled,
}: {
  computers: readonly Computer[];
  /** The computer list has loaded, so a computer missing from it is really gone. */
  settled: boolean;
}) {
  const workbench = useWorkbench();
  const cache = useQueryClient();
  const openScene = useOpenScene();
  const desktop = useDesktopBridge();
  const history = closedHistory(desktop !== undefined);
  const latest = useStore(history, (entries) => entries.at(-1)?.id);
  const hasClosed = latest !== undefined;
  // Presses run one after another: each one reopens the close before the last.
  const queue = useRef(Promise.resolve());

  const known = computers.map(({ environmentId }) => environmentId).join("\n");
  useEffect(() => {
    if (!settled) return;
    const environments = new Set(known.split("\n"));
    retainClosed(history, (entry) => environments.has(entry.environmentId));
  }, [history, known, settled]);

  async function reopen() {
    await pendingClosesSettled();
    const entry = history.getState().at(-1);
    if (!entry) return;
    const forget = () => {
      retainClosed(history, ({ id }) => id !== entry.id);
      settleClosedNotice(entry.id);
    };
    const computer = computers.find(({ environmentId }) => environmentId === entry.environmentId);
    try {
      const client = computerClient(workbench, entry.environmentId);
      // `computerClient` falls back to the current computer; never restore onto a different one.
      if (client.target.environmentId !== entry.environmentId)
        throw new Error("The computer is not connected.");
      const receipt = await restoreClosed(cache, client, entry);
      forget();
      const message = reopenedMessage(entry, receipt);
      const { restored } = receipt;
      if (restored)
        openScene({
          kind: "workbench",
          environmentId: entry.environmentId,
          coreId: entry.coreId,
          spaceId: restored.spaceId,
          tabId: restored.tabId,
          paneId: restored.paneId,
        });
      if (!message) toast.dismiss(MESSAGE.id);
      else
        (restored ? toast : toast.error)(message.title, {
          ...MESSAGE,
          style: besideSidebar(),
          description: message.description,
        });
    } catch (error) {
      const failure = reopenFailure(entry, error, computer?.name || "this computer");
      if (!failure.retry) forget();
      toast.error(failure.title, {
        ...MESSAGE,
        style: besideSidebar(),
        description: failure.description,
      });
    }
  }

  useShortcut(
    "reopen-closed",
    () => {
      queue.current = queue.current.then(reopen);
    },
    {
      available: hasClosed,
      availableNow: () => hasClosed || hasPendingClose(),
      // The palette only runs a Command whose target did not change while it was closing.
      ...(hasClosed ? { target: latest } : { unavailableReason: "Nothing closed to reopen" }),
    },
  );
  const controls = desktop?.windowControls;
  useShortcut("close-window", () => controls?.run("close"), { registered: controls !== undefined });
  return null;
}
