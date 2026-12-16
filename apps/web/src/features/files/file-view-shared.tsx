import { FILES_TEXT_MAX_LINES } from "@sigo/files/contract";
import { useEffect, useRef } from "react";

import { toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import {
  formatRelativeAge,
  type FileReadDocument,
  type FileReadViewState,
} from "./file-read-query.ts";

// Shared view primitives and clipboard helper used across FilesRail, FilePeekSheet, FilePeekOverlay, and FilePaneView.

export interface FileStatusStrip {
  readonly text: string;
  readonly right?: string | undefined;
  readonly live?: boolean | undefined;
}

export const FILE_SKELETON_BARS: readonly { readonly id: string; readonly width: number }[] = [
  { id: "b0", width: 220 },
  { id: "b1", width: 300 },
  { id: "b2", width: 180 },
  { id: "b3", width: 0 },
  { id: "b4", width: 260 },
  { id: "b5", width: 340 },
  { id: "b6", width: 120 },
  { id: "b7", width: 0 },
  { id: "b8", width: 280 },
  { id: "b9", width: 200 },
  { id: "b10", width: 320 },
  { id: "b11", width: 160 },
];

/** Copy a path or code selection via Desktop clipboard bridge or browser clipboard, reporting a toast. */
export async function copyFileText(
  value: string,
  label: string,
  desktopBridge?: DesktopWorkbench,
): Promise<void> {
  if (await copyText(value, "Could not copy path.", desktopBridge)) toast.success(label);
}

/** Writes `value` to the clipboard; on failure toasts `failure` and resolves `false`. */
export async function copyText(
  value: string,
  failure: string,
  desktopBridge?: DesktopWorkbench,
): Promise<boolean> {
  try {
    if (desktopBridge) await desktopBridge.clipboard.writeText(value);
    else await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // The clipboard refused (no permission, insecure context): report it instead of claiming the copy.
    toast.error(failure);
    return false;
  }
}

/** Compute the default status strip for deleted (`gone`) or oversized truncated files, respecting any live override. */
export function computeFileStatusStrip(
  readState: FileReadViewState,
  override: FileStatusStrip | undefined,
  nowMs: number | undefined,
): FileStatusStrip | undefined {
  if (override) return override;
  if (readState.status === "gone") {
    const age = readState.document.deletedAt
      ? formatRelativeAge(readState.document.deletedAt, nowMs)
      : "Just now";
    return {
      text: "This file was deleted. Showing the last version read.",
      right: age,
    };
  }
  const meta = readState.meta;
  if (meta && meta.kind === "text" && meta.truncated) {
    const shown = (meta.lineCount ?? FILES_TEXT_MAX_LINES).toLocaleString("en-US");
    const total = meta.totalLineCount ? meta.totalLineCount.toLocaleString("en-US") : null;
    return {
      text: total
        ? `Large file. Showing the first ${shown} of ${total} lines.`
        : `Large file. Showing the first ${shown} lines.`,
      right: "Open in editor to see all",
    };
  }
  return undefined;
}

/** Shared loading skeleton for Peek and File pane bodies. */
export function FileLoadingSkeleton({
  dataSlot,
  barCount = FILE_SKELETON_BARS.length,
}: {
  readonly dataSlot: string;
  readonly barCount?: number | undefined;
}) {
  return (
    <div
      role="status"
      aria-label="Reading file from the computer"
      className="file-peek-loading"
      data-slot={dataSlot}
    >
      {FILE_SKELETON_BARS.slice(0, barCount).map((bar) => (
        <span
          key={bar.id}
          aria-hidden="true"
          className="file-peek-skeleton-bar"
          data-bar-w={bar.width}
        />
      ))}
    </div>
  );
}

/** Shared Blob object-URL image viewer (renders SVG strictly as `<img>`, never inlined, revokes URL on unmount). */
export function FileBlobImageViewer({
  name,
  document,
  dataSlot,
  onDimensions,
}: {
  readonly name: string;
  readonly document: FileReadDocument;
  readonly dataSlot: string;
  readonly onDimensions?:
    | ((dims: { readonly width: number; readonly height: number } | null) => void)
    | undefined;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const img = imgRef.current;
    const copy = new Uint8Array(document.bytes.byteLength);
    copy.set(document.bytes);
    const blob = new Blob([copy], { type: document.meta.mime });
    const url = URL.createObjectURL(blob);
    if (img) {
      img.src = url;
    }
    return () => {
      if (img) {
        img.removeAttribute("src");
      }
      URL.revokeObjectURL(url);
    };
  }, [document.bytes, document.meta.mime]);

  return (
    <figure className="file-peek-image-figure" data-slot={dataSlot}>
      <img
        ref={imgRef}
        alt={`Preview of ${name}`}
        className="file-peek-image"
        onLoad={
          onDimensions
            ? (event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  onDimensions({ width: img.naturalWidth, height: img.naturalHeight });
                } else {
                  onDimensions(null);
                }
              }
            : undefined
        }
      />
    </figure>
  );
}

/** Shared segmented view switch for Peek and File panes (`Preview | Source | Diff`, `Preview | Source`, or `File | Diff`). */
export function FileViewModeTabs({
  dataSlot,
  isMarkdownReady,
  canShowDiff,
  isDiffActive,
  markdownMode,
  onSelectFile,
  onSelectDiff,
  onSelectMarkdownMode,
}: {
  readonly dataSlot: string;
  readonly isMarkdownReady: boolean;
  readonly canShowDiff: boolean;
  readonly isDiffActive: boolean;
  readonly markdownMode: "preview" | "source";
  readonly onSelectFile: () => void;
  readonly onSelectDiff: () => void;
  readonly onSelectMarkdownMode: (mode: "preview" | "source") => void;
}) {
  if (isMarkdownReady && canShowDiff) {
    return (
      <div role="tablist" aria-label="File view" className="file-peek-seg" data-slot={dataSlot}>
        <button
          type="button"
          role="tab"
          aria-selected={!isDiffActive && markdownMode === "preview"}
          className="file-peek-seg-tab"
          onClick={() => {
            onSelectMarkdownMode("preview");
            onSelectFile();
          }}
        >
          Preview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isDiffActive && markdownMode === "source"}
          className="file-peek-seg-tab"
          onClick={() => {
            onSelectMarkdownMode("source");
            onSelectFile();
          }}
        >
          Source
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isDiffActive}
          className="file-peek-seg-tab"
          onClick={onSelectDiff}
        >
          Diff
        </button>
      </div>
    );
  }
  if (isMarkdownReady) {
    return (
      <div role="tablist" aria-label="File view" className="file-peek-seg" data-slot={dataSlot}>
        <button
          type="button"
          role="tab"
          aria-selected={markdownMode === "preview"}
          className="file-peek-seg-tab"
          onClick={() => onSelectMarkdownMode("preview")}
        >
          Preview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={markdownMode === "source"}
          className="file-peek-seg-tab"
          onClick={() => onSelectMarkdownMode("source")}
        >
          Source
        </button>
      </div>
    );
  }
  if (canShowDiff) {
    return (
      <div role="tablist" aria-label="File view" className="file-peek-seg" data-slot={dataSlot}>
        <button
          type="button"
          role="tab"
          aria-selected={!isDiffActive}
          className="file-peek-seg-tab"
          onClick={onSelectFile}
        >
          File
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isDiffActive}
          className="file-peek-seg-tab"
          onClick={onSelectDiff}
        >
          Diff
        </button>
      </div>
    );
  }
  return null;
}
