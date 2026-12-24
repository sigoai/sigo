import { useStore } from "@sigo/state/react";

import { Button } from "../../ui/index.ts";
import type { TerminalSession } from "./terminal-session.ts";

/** Images on their way to the program, and why one did not arrive (MainInsertFile board). */
export function TerminalImageStatus({ session }: { session: TerminalSession }) {
  const { store, images } = session;
  const upload = useStore(store, (state) => state.imageUpload);
  const notice = useStore(store, (state) => state.imageNotice);
  const over = useStore(store, (state) => state.imageOver);
  const controlled = useStore(store, (state) => state.controlled);
  return (
    <>
      {over && (
        <div className="pointer-events-none absolute inset-2 flex flex-col items-center justify-center gap-1 rounded-inner bg-surface-popover text-body text-fg ring-2 ring-line-focus ring-inset">
          <strong>
            {controlled
              ? "Upload the image and insert its path"
              : "Continue here and insert the path"}
          </strong>
          <span className="text-label text-fg-muted">Nothing runs until you press Enter.</span>
        </div>
      )}
      {(upload || notice) && (
        <div className="ring-hairline absolute inset-x-2 bottom-2 flex flex-col gap-2 rounded-inner bg-surface-popover px-3 py-2 text-label text-fg shadow-rest ring-line-hair">
          {upload && (
            <div className="flex items-center justify-between gap-3">
              <span role="status">
                {upload.count > 1
                  ? `Uploading image ${String(upload.current)} of ${String(upload.count)}`
                  : "Uploading image"}
              </span>
              <Button type="button" variant="secondary" size="small" onClick={images.cancel}>
                Cancel
              </Button>
            </div>
          )}
          {notice && (
            <div className="flex items-center justify-between gap-3">
              <span role="alert">{notice}</span>
              <Button type="button" variant="secondary" size="small" onClick={images.dismiss}>
                Dismiss
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
