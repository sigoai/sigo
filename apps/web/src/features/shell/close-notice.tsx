import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { computerLink } from "../environment/computer-links.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";

/** What was just closed or opened again (MainUndoClose board, decision 0184). */
export interface ShownCloseNotice {
  readonly environmentId: string;
  readonly coreId: string;
  readonly text: string;
  readonly detail: string | null;
  readonly failed: boolean;
  /** Resolves with where the tab is now, or undefined when it could not come back. */
  readonly undo: (() => Promise<{ spaceId: string; tabId: string } | undefined>) | undefined;
  /** Its time stops while the pointer or the keyboard is on it. */
  readonly hold: (held: boolean) => void;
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
    <div role="status" className="fixed right-4 bottom-4 z-(--z-overlay)">
      {notice && (
        <div
          data-slot="close-notice"
          onPointerEnter={() => notice.hold(true)}
          onPointerLeave={() => notice.hold(false)}
          onFocus={() => notice.hold(true)}
          onBlur={() => notice.hold(false)}
          className="flex max-w-90 items-center gap-3 rounded-card border border-line-overlay bg-surface-popover py-2 pr-2 pl-4 text-body text-fg shadow-overlay"
        >
          <div className="flex min-w-0 flex-col py-0.5">
            <span className={notice.failed ? "truncate text-danger" : "truncate"}>
              {notice.text}
            </span>
            {failed === notice && (
              <span className="text-label text-danger">It did not open again. Try again.</span>
            )}
            {notice.detail && <span className="text-label text-fg-muted">{notice.detail}</span>}
          </div>
          {notice.undo && (
            <Button
              type="button"
              size="small"
              aria-label="Undo close"
              onClick={() => void undo(notice)}
            >
              Undo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
