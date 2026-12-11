import { File } from "lucide-react";
import { useRef } from "react";

import { Button, cn } from "../../ui/index.ts";
import type { TerminalUploadState } from "./terminal-file-upload.ts";

function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

export function TerminalFileUploadFeedback({
  state,
  onCancel,
  onChoose,
  onClose,
  onView,
}: {
  state: TerminalUploadState;
  onCancel: () => void;
  onChoose: (files: FileList) => void;
  onClose: () => void;
  onView: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const inProgress = state.kind === "uploading" || state.kind === "inserting";
  const progress =
    state.kind === "uploading"
      ? state.finishing
        ? undefined
        : state.total > 0
          ? Math.floor((state.received * 100) / state.total)
          : 0
      : 100;
  const canChoose = state.kind === "failed" || (state.kind === "done" && state.partial);
  return (
    <div
      data-slot="terminal-file-upload"
      data-state={state.kind}
      className="m-1.5 flex flex-none flex-wrap items-center gap-2.5 rounded-row bg-fill-regular py-2 pr-2 pl-3"
    >
      <File
        aria-hidden="true"
        className={cn("size-4 flex-none", {
          "text-danger": state.kind === "failed",
          "text-status-attention": state.kind === "unknown",
          "text-status-done": state.kind === "done",
          "text-fg-muted": inProgress,
        })}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span role="status" className="truncate font-medium">
            {state.title}
          </span>
          {inProgress && (
            <span className="text-caption text-fg-subtle">
              {bytes(state.kind === "uploading" ? state.received : state.total)} /{" "}
              {bytes(state.total)} · {state.computer}
            </span>
          )}
        </div>
        {inProgress && (
          <div
            role="progressbar"
            aria-label="File upload"
            aria-valuenow={progress}
            className="h-0.75 overflow-hidden rounded-capsule bg-fill-strong"
          >
            {progress === undefined ? (
              <div className="h-full w-1/3 animate-pulse rounded-capsule bg-accent motion-reduce:animate-none" />
            ) : (
              <div className="h-full rounded-capsule bg-accent" style={{ width: `${progress}%` }} />
            )}
          </div>
        )}
        {state.detail && (
          <p aria-live="polite" className="m-0 text-caption leading-4 wrap-anywhere text-fg-muted">
            {state.detail}
          </p>
        )}
      </div>
      <div className="flex flex-none items-center gap-1">
        {state.kind === "uploading" && (
          <Button type="button" size="small" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        {canChoose && (
          <>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = event.currentTarget.files;
                if (files?.length) onChoose(files);
                event.currentTarget.value = "";
              }}
            />
            <Button
              type="button"
              size="small"
              variant="float"
              onClick={() => picker.current?.click()}
            >
              Choose again…
            </Button>
          </>
        )}
        {state.kind === "unknown" && (
          <Button type="button" size="small" variant="float" onClick={onView}>
            View terminal
          </Button>
        )}
        {!inProgress && (
          <Button type="button" size="small" variant="ghost" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    </div>
  );
}
