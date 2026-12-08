import { viewedTurnKey, type InboxEntry } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef } from "react";

import { useWorkbench } from "../workbench/workbench-context.ts";
import { markInbox } from "./inbox-api.ts";

/** Marks a terminal displayed in the foreground window as read once per turn; skips background tabs and occluded Panes. */
export function useSeenAgent(entry: InboxEntry | undefined, visible: boolean): void {
  const client = useWorkbench();
  const seen = useRef<string>(undefined);
  const completion = entry?.group === "done" ? viewedTurnKey(entry) : undefined;
  const update = useEffectEvent(() => {
    if (!visible || document.visibilityState !== "visible" || !document.hasFocus()) {
      seen.current = undefined;
      return;
    }
    if (!entry || completion === undefined || seen.current === completion) return;
    seen.current = completion;
    void markInbox(client, entry, "read").catch(() => {
      if (seen.current === completion) seen.current = undefined;
    });
  });
  useEffect(() => {
    update();
    if (!visible) return;
    const refresh = () => update();
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [completion, visible]);
}
