import {
  buildCodeLineRows,
  resolveWrapMode,
  type CodeLineRow,
  type LineRange,
  type TokenizedLine,
} from "@sigo/code-view";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import {
  useSyntaxHighlight,
  type SyntaxHighlightClient,
  type SyntaxHighlightState,
} from "./syntax-highlight-client.ts";

// Virtualized read-only code and diff line viewer (ADR-0039, Decision 0081, SIGO-424):
// - Paints plain text synchronously on frame 0 so large files (2,000+ lines) never block initial render.
// - Swaps in Worker-produced `--syntax-*` tokens asynchronously; degrades silently to plain text on error.
// - Horizontal scroll only (code never wraps).
// - Ready for Stage 5 consumers: Diff rows (`rows`), agent just-written ranges, line selection, and target lines.

export const CODE_LINE_HEIGHT = 20;

export interface CodeLineViewerProps {
  readonly path: string;
  readonly text: string;
  readonly lines: readonly string[];
  /** Optional pre-built rows (e.g., server-parsed Diff hunks from `buildDiffLineRows` in SIGO-428). */
  readonly rows?: readonly CodeLineRow[] | undefined;
  readonly gone?: boolean | undefined;
  readonly sensitive?: boolean | undefined;
  readonly selectedRange?: LineRange | null | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly targetLine?: number | null | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
  readonly highlightStateOverride?: SyntaxHighlightState | undefined;
  readonly onLinePointerDown?: ((lineNumber: number, shiftKey: boolean) => void) | undefined;
  readonly onLinePointerEnter?: ((lineNumber: number) => void) | undefined;
  readonly onScrollChange?: ((scrollTop: number, clientHeight: number) => void) | undefined;
  readonly ariaLabel?: string | undefined;
}

/** Render a single tokenized line using `--syntax-*` CSS classes (`data-syntax`). */
export function renderTokenizedLine(tokens: TokenizedLine, fallbackText: string): ReactNode {
  if (tokens.length === 0) return fallbackText || " ";
  if (
    tokens.length === 1 &&
    tokens[0]?.role === "plain" &&
    !tokens[0].italic &&
    !tokens[0].bold &&
    !tokens[0].underline
  ) {
    return tokens[0].text || " ";
  }
  const nodes: ReactNode[] = [];
  let charOffset = 0;
  for (const token of tokens) {
    const tokenKey = `${charOffset}:${token.role}`;
    charOffset += token.text.length;
    nodes.push(
      <span
        key={tokenKey}
        className="code-tok"
        data-syntax={token.role}
        data-italic={token.italic || undefined}
        data-bold={token.bold || undefined}
        data-underline={token.underline || undefined}
      >
        {token.text}
      </span>,
    );
  }
  return nodes;
}

export function CodeLineViewer({
  path,
  text,
  lines,
  rows: externalRows,
  gone = false,
  sensitive = false,
  selectedRange,
  justWrittenRanges,
  targetLine,
  highlightClient,
  highlightStateOverride,
  onLinePointerDown,
  onLinePointerEnter,
  onScrollChange,
  ariaLabel = "File content",
}: CodeLineViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const highlight = useSyntaxHighlight({
    code: text,
    pathOrLang: path,
    enabled: !externalRows && !gone,
    sensitive,
    client: highlightClient,
  });

  const rows: readonly CodeLineRow[] =
    externalRows ??
    buildCodeLineRows({
      lines,
      tokensByLine: highlight.tokens,
      selectedRange,
      justWrittenRanges,
      targetLine,
    });

  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CODE_LINE_HEIGHT,
    overscan: 16,
  });

  // Scroll to `targetLine` once when opened from a terminal `path:line` link (FilePeek `fromTerminal`, SIGO-429).
  // Track the scrolled `(path, targetLine)` key so subsequent live edits do not snap the viewport back after the user scrolls.
  const scrolledTargetKeyRef = useRef<string | null>(null);
  const targetKey =
    targetLine !== undefined && targetLine !== null && targetLine >= 1
      ? `${path}\0${targetLine}`
      : null;
  const targetRowIndex =
    targetKey !== null ? rows.findIndex((row) => row.lineNumber === targetLine) : -1;
  useLayoutEffect(() => {
    if (targetKey === null) {
      scrolledTargetKeyRef.current = null;
      return;
    }
    if (targetRowIndex < 0 || scrolledTargetKeyRef.current === targetKey) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    scrolledTargetKeyRef.current = targetKey;
    const viewportHeight = scrollEl.clientHeight;
    const centeredOffset = Math.max(
      0,
      Math.round(
        targetRowIndex * CODE_LINE_HEIGHT - Math.max(0, (viewportHeight - CODE_LINE_HEIGHT) / 2),
      ),
    );
    scrollEl.scrollTop = centeredOffset;
    virtualizer.scrollToOffset(centeredOffset);
  }, [targetKey, targetRowIndex, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();
  const renderedItems =
    virtualItems.length > 0
      ? virtualItems
      : rows.slice(0, 120).map((_, index) => ({
          index,
          start: index * CODE_LINE_HEIGHT,
          key: index,
        }));

  const highlightState: SyntaxHighlightState =
    highlightStateOverride ?? (gone ? "plain" : highlight.state);
  const wrapMode = resolveWrapMode(externalRows ? "diff" : "code");

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label={ariaLabel}
      className="file-peek-code-scroll"
      data-slot="file-peek-code"
      data-wrap={wrapMode}
      data-highlight-state={highlightState}
      data-language={highlight.language ?? undefined}
      onScroll={
        onScrollChange
          ? (event) =>
              onScrollChange(event.currentTarget.scrollTop, event.currentTarget.clientHeight)
          : undefined
      }
    >
      <div
        className="file-peek-code-canvas"
        style={{
          height: Math.max(virtualizer.getTotalSize(), renderedItems.length * CODE_LINE_HEIGHT),
        }}
      >
        {renderedItems.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const lineNumber = row.lineNumber;
          return (
            <div
              key={item.key}
              className="file-peek-code-line"
              data-kind={row.kind}
              data-line-number={lineNumber ?? undefined}
              data-gone={gone || undefined}
              data-selectable={Boolean(onLinePointerDown && lineNumber !== null) || undefined}
              data-selected={row.selected || undefined}
              data-just-written={row.justWritten || undefined}
              data-target={row.target || undefined}
              style={{ top: item.start }}
              onPointerDown={
                onLinePointerDown && lineNumber !== null
                  ? (event) => onLinePointerDown(lineNumber, event.shiftKey)
                  : undefined
              }
              onPointerEnter={
                onLinePointerEnter && lineNumber !== null
                  ? () => onLinePointerEnter(lineNumber)
                  : undefined
              }
            >
              <span aria-hidden="true" className="file-peek-line-num">
                {lineNumber !== null ? lineNumber : ""}
              </span>
              <span
                aria-hidden="true"
                className="file-peek-line-sign"
                data-sign={row.sign || undefined}
              >
                {row.sign || " "}
              </span>
              <span className="file-peek-line-text">
                {gone ? row.text || " " : renderTokenizedLine(row.tokens, row.text)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
