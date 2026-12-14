import type { FilesFileReadMeta } from "@sigo/files/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef } from "react";

import type { FileReadViewState } from "./file-read-query.ts";
import { detectLanguageLabel, formatFileSize, formatImageFormatLabel } from "./file-read-query.ts";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

/** Extension point for SIGO-424 (Shiki syntax highlighting & Markdown preview) and SIGO-428 (Diff). */
export interface FilePeekTextViewerProps {
  readonly path: string;
  readonly meta: FilesFileReadMeta;
  readonly text: string;
  readonly lines: readonly string[];
  readonly gone: boolean;
  readonly onOpenFileLink?: ((targetPath: string) => void) | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
}

const LINE_HEIGHT = 20;

/** Virtualized plain-text line viewer (default text body until SIGO-424 plugs in Shiki highlighting). */
export function FilePeekPlainTextViewer({
  lines,
  gone,
}: {
  readonly lines: readonly string[];
  readonly gone: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 16,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const renderedItems =
    virtualItems.length > 0
      ? virtualItems
      : lines.slice(0, 120).map((_, index) => ({
          index,
          start: index * LINE_HEIGHT,
          key: index,
        }));

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label="File content"
      className="file-peek-code-scroll"
      data-slot="file-peek-code"
    >
      <div
        className="file-peek-code-canvas"
        style={{ height: Math.max(virtualizer.getTotalSize(), renderedItems.length * LINE_HEIGHT) }}
      >
        {renderedItems.map((item) => {
          const text = lines[item.index] ?? "";
          return (
            <div
              key={item.key}
              className="file-peek-code-line"
              data-gone={gone || undefined}
              style={{ top: item.start }}
            >
              <span aria-hidden="true" className="file-peek-line-num">
                {item.index + 1}
              </span>
              <span aria-hidden="true" className="file-peek-line-sign">
                {" "}
              </span>
              <span className="file-peek-line-text">{text || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function computeFooterInfo(
  path: string,
  readState: FileReadViewState,
  computerName: string | undefined,
  imageDims: { readonly width: number; readonly height: number } | null,
): string {
  const meta: FilesFileReadMeta | undefined = readState.meta;
  if (readState.status === "loading" && !meta) {
    return computerName ? `Reading from ${computerName}` : "Reading from this computer";
  }
  if (!meta) return "";
  if (meta.kind === "binary") {
    return `Binary · ${formatFileSize(meta.size)}`;
  }
  if (meta.kind === "image") {
    const fmt = formatImageFormatLabel(meta.mime);
    const sizeLabel = formatFileSize(meta.size);
    return imageDims
      ? `${fmt} · ${imageDims.width} × ${imageDims.height} · ${sizeLabel}`
      : `${fmt} · ${sizeLabel}`;
  }
  const lang = detectLanguageLabel(path, meta.mime);
  if (meta.truncated) {
    return `${lang} · ${formatFileSize(meta.size)}`;
  }
  if (readState.status === "loading") {
    return computerName ? `Reading from ${computerName}` : "Reading from this computer";
  }
  const lineCount = meta.lineCount ?? readState.document?.lines?.length ?? 0;
  return `${lang} · ${lineCount.toLocaleString("en-US")} ${lineCount === 1 ? "line" : "lines"}`;
}
