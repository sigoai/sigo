import type { BotProofFileChange, BotProofMedia } from "@sigo/bots/contract";
import { ChevronLeft, ChevronRight, FileCode2, Film, Image, RefreshCw } from "lucide-react";
import { useState } from "react";

import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/index.ts";

export interface ProofDiffViewerData {
  readonly proofId: string;
  readonly taskNumber: number;
  readonly title: string;
  readonly additions: number;
  readonly deletions: number;
  readonly totalFiles: number;
  readonly files: readonly BotProofFileChange[];
}

function diffLineClass(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++"))
    return "text-fg-diff-added bg-fill-diff-added";
  if (line.startsWith("-") && !line.startsWith("---"))
    return "text-fg-diff-removed bg-fill-diff-removed";
  if (line.startsWith("@@")) return "text-fg-subtle bg-fill-segment";
  return "text-fg-muted";
}

function buildNumberedDiffLines(
  filePath: string,
  diff: string,
): readonly { readonly id: string; readonly text: string }[] {
  const raw = diff.split("\n");
  const lines: { readonly id: string; readonly text: string }[] = [];
  for (let lineNo = 0; lineNo < raw.length; lineNo += 1) {
    lines.push({ id: `${filePath}:L${lineNo + 1}`, text: raw[lineNo] ?? "" });
  }
  return lines;
}

/**
 * Sigo's read-only Changes diff viewer opened from a Delivery DecisionCard or Bot Home Materials
 * (Decision 0038 & 0050: strictly read-only — no staging, discarding, committing, or reverting).
 */
export function BotProofDiffDialog({
  open,
  data,
  initialFilePath,
  loading = false,
  error,
  onRetry,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly data: ProofDiffViewerData | undefined;
  readonly initialFilePath?: string | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [selectedPath, setSelectedPath] = useState<string | undefined>(initialFilePath);
  const files = data?.files ?? [];
  const activePath =
    (selectedPath && files.some((file) => file.path === selectedPath) ? selectedPath : undefined) ??
    (initialFilePath && files.some((file) => file.path === initialFilePath)
      ? initialFilePath
      : undefined) ??
    files[0]?.path;
  const activeFile = files.find((file) => file.path === activePath);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="bot-proof-diff-dialog"
        className="flex h-[80vh] w-[92vw] max-w-5xl flex-col gap-3 overflow-hidden p-0"
      >
        <DialogHeader className="flex flex-none flex-row items-center justify-between gap-3 border-b border-line-hair px-5 py-3.5 text-left">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <DialogTitle className="flex items-center gap-2 text-body-lg font-semibold text-fg">
              <FileCode2 aria-hidden="true" className="size-4 flex-none text-fg-muted" />
              {data && (
                <span className="flex-none font-mono text-caption text-fg-subtle">
                  #{data.taskNumber}
                </span>
              )}
              <span className="truncate">{data?.title ?? "Delivery changes"}</span>
            </DialogTitle>
            <DialogDescription className="m-0 flex items-center gap-2.5 text-label text-fg-subtle">
              <span>View-only diff</span>
              {data && (
                <>
                  <span>
                    {data.totalFiles} {data.totalFiles === 1 ? "file" : "files"}
                  </span>
                  <span className="font-mono text-caption">
                    <span className="text-fg-diff-added">+{data.additions}</span>{" "}
                    <span className="text-fg-diff-removed">−{data.deletions}</span>
                  </span>
                </>
              )}
            </DialogDescription>
          </div>
        </DialogHeader>

        {error ? (
          <div
            role="alert"
            className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <p className="m-0 text-body text-danger">{error}</p>
            {onRetry && (
              <Button type="button" size="small" variant="secondary" onClick={onRetry}>
                <RefreshCw aria-hidden="true" className="size-3.5" />
                <span>Retry</span>
              </Button>
            )}
          </div>
        ) : loading && files.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 text-body text-fg-subtle">
            Loading diff…
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 text-body text-fg-subtle">
            No file changes recorded for this delivery.
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <nav
              aria-label="Changed files"
              className="flex w-64 flex-none flex-col overflow-auto border-r border-line-hair bg-surface-card-dim p-2"
            >
              {files.map((file) => {
                const selected = file.path === activeFile?.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    data-slot="proof-diff-file-tab"
                    data-file-path={file.path}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => setSelectedPath(file.path)}
                    className={cn(
                      "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 px-2.5 text-left font-mono text-caption transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                      selected
                        ? "bg-fill-selected text-fg"
                        : "bg-transparent text-fg-muted hover:bg-fill-hover",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{file.path}</span>
                    {file.binary ? (
                      <span className="flex-none text-fg-subtle">binary</span>
                    ) : (
                      <span className="flex-none">
                        <span className="text-fg-diff-added">+{file.add}</span>{" "}
                        <span className="text-fg-diff-removed">−{file.del}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="flex min-w-0 flex-1 flex-col overflow-auto bg-surface-ground p-4">
              {activeFile && (
                <>
                  <div className="mb-3 flex items-center gap-2 border-b border-line-hair pb-2 font-mono text-label text-fg">
                    <span className="min-w-0 flex-1 truncate font-medium">{activeFile.path}</span>
                    <span className="rounded-capsule bg-fill-chip px-2 py-0.5 font-sans text-caption text-fg-muted">
                      {activeFile.status}
                    </span>
                  </div>
                  {activeFile.binary ? (
                    <p
                      data-slot="proof-diff-binary-note"
                      className="m-0 rounded-inner bg-surface-card-dim p-4 text-body text-fg-muted ring-1 ring-line-hair"
                    >
                      Binary file is not shown in the diff viewer.
                    </p>
                  ) : activeFile.oversized ? (
                    <p
                      data-slot="proof-diff-oversized-note"
                      className="m-0 rounded-inner bg-surface-card-dim p-4 text-body text-fg-muted ring-1 ring-line-hair"
                    >
                      File diff is oversized and omitted from inline preview (+{activeFile.add} −
                      {activeFile.del}).
                    </p>
                  ) : activeFile.diff ? (
                    <pre
                      data-slot="proof-diff-content"
                      className="m-0 overflow-auto rounded-inner bg-surface-card p-3 font-mono text-caption leading-5 ring-1 ring-line-hair"
                    >
                      {buildNumberedDiffLines(activeFile.path, activeFile.diff).map((line) => (
                        <div
                          key={line.id}
                          className={cn("px-2 whitespace-pre", diffLineClass(line.text))}
                        >
                          {line.text || " "}
                        </div>
                      ))}
                    </pre>
                  ) : (
                    <p className="m-0 rounded-inner bg-surface-card-dim p-4 text-body text-fg-muted ring-1 ring-line-hair">
                      Line summary recorded (+{activeFile.add} −{activeFile.del}); unified patch
                      body was omitted.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Lightbox viewer for QA screenshots and recordings attached to Delivery evidence (`Proof`). */
export function BotProofMediaDialog({
  open,
  title,
  media,
  initialMediaId,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly media: readonly BotProofMedia[];
  readonly initialMediaId?: string | undefined;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const initialIndex = Math.max(
    0,
    initialMediaId ? media.findIndex((item) => item.id === initialMediaId) : 0,
  );
  const [index, setIndex] = useState(initialIndex);
  const safeIndex = index < media.length ? index : 0;
  const current = media[safeIndex];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="bot-proof-media-dialog"
        className="flex max-w-3xl flex-col gap-3 p-5"
      >
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 text-body-lg font-semibold text-fg">
            {current?.kind === "recording" ? (
              <Film aria-hidden="true" className="size-4 flex-none text-fg-muted" />
            ) : (
              <Image aria-hidden="true" className="size-4 flex-none text-fg-muted" />
            )}
            <span>{current?.label ?? title}</span>
          </DialogTitle>
          <DialogDescription className="m-0 text-label text-fg-subtle">
            {title}
            {current?.durationLabel ? ` · ${current.durationLabel}` : ""}
            {media.length > 1 ? ` · ${safeIndex + 1} / ${media.length}` : ""}
          </DialogDescription>
        </DialogHeader>

        {current ? (
          <div className="flex min-h-64 items-center justify-center overflow-hidden rounded-card bg-surface-card-dim p-4 ring-1 ring-line-hair">
            {current.kind === "screenshot" && (current.dataUrl || current.assetPath) ? (
              <img
                src={current.dataUrl ?? current.assetPath}
                alt={current.label}
                className="max-h-[60vh] max-w-full rounded-inner object-contain"
              />
            ) : current.kind === "recording" && (current.dataUrl || current.assetPath) ? (
              <video
                src={current.dataUrl ?? current.assetPath}
                controls
                className="max-h-[60vh] max-w-full rounded-inner"
              >
                <track kind="captions" />
              </video>
            ) : (
              <div className="flex flex-col items-center gap-2 text-center text-body text-fg-muted">
                <span>{current.label}</span>
                <span className="font-mono text-caption text-fg-subtle">{current.mimeType}</span>
              </div>
            )}
          </div>
        ) : null}

        {media.length > 1 && (
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => setIndex((safeIndex - 1 + media.length) % media.length)}
            >
              <ChevronLeft aria-hidden="true" className="size-3.5" />
              <span>Previous</span>
            </Button>
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => setIndex((safeIndex + 1) % media.length)}
            >
              <span>Next</span>
              <ChevronRight aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
