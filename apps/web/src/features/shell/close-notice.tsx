import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { NoticeButton, NoticeCard } from "../../ui/index.ts";
import { computerLink } from "../environment/computer-links.ts";
import { useShortcut, useShortcutHint } from "../keyboard/shortcuts.ts";

/** What was just closed or opened again (MainUndoClose board, decision 0184). */
export interface ShownCloseNotice {
  readonly environmentId: string;
  readonly coreId: string;
  readonly text: string;
  readonly detail: string | null;
  /** Resolves with where the tab is now, or undefined when it could not come back. */
  readonly undo: (() => Promise<{ spaceId: string; tabId: string } | undefined>) | undefined;
  /** Its time stops while the pointer or the keyboard is on it. */
  readonly hold: (held: boolean) => void;
  /** Ends it at once, and with it what can no longer be undone. */
  readonly close: () => void;
}

/**
 * The workbench writes it, and the shell shows it: a person who goes to another page can still undo.
 * One notice at a time, the newest.
 */
export const closeNoticeStore = createStore<{ readonly notice: ShownCloseNotice | undefined }>(
  () => ({ notice: undefined }),
  { register: true },
);

export function CloseNotice() {
  const notice = useStore(closeNoticeStore, (state) => state.notice);
  const navigate = useNavigate();
  const keys = useShortcutHint("reopen-closed");
  const [failed, setFailed] = useState<ShownCloseNotice>();
  async function undo(shown: ShownCloseNotice) {
    const { environmentId, coreId } = shown;
    setFailed(undefined);
    const place = await shown.undo?.().catch(() => {
      setFailed(shown);
    });
    if (!place) return;
    const { spaceId, tabId } = place;
    await navigate(computerLink(environmentId, { core: coreId, space: spaceId, layoutTab: tabId }));
  }
  useShortcut("reopen-closed", () => notice && void undo(notice), {
    available: notice?.undo !== undefined,
  });
  return (
    // Always there, so that a screen reader hears what appears in it.
    <div role="status" className="workbench-notice">
      {notice && (
        <NoticeCard
          data-slot="close-notice"
          onPointerEnter={() => notice.hold(true)}
          onPointerLeave={() => notice.hold(false)}
          onFocus={() => notice.hold(true)}
          onBlur={() => notice.hold(false)}
          text={notice.text}
          detail={[failed === notice && "It did not open again. Try again.", notice.detail]
            .filter(Boolean)
            .join(" ")}
          onClose={notice.close}
          className="pointer-events-auto"
        >
          {notice.undo && (
            <NoticeButton keys={keys} aria-label="Undo close" onClick={() => void undo(notice)}>
              Undo
            </NoticeButton>
          )}
        </NoticeCard>
      )}
    </div>
  );
}
