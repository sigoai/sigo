import { buildCodeLineRows, type CodeLineRow, type TokenizedLine } from "@sigo/code-view";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { useRem } from "../hooks/use-rem.ts";
import { useSyntaxHighlight, type SyntaxHighlightClient } from "./syntax-highlight-client.ts";

// Read-only lines of a file or of a diff, as the DiffLines board draws them (decision 0187). Only the
// lines near the view are in the page. Text shows at once; the Worker's colors arrive after it.

/** Heights in rem; `code-view.css` gives the rows the same. */
export const CODE_LINE_REM = 1.375;
/** The row that stands for the unchanged lines between two changes. */
const CODE_GAP_REM = 2.125;

const rowRem = (row: CodeLineRow | undefined) =>
  row?.kind === "hunk" ? CODE_GAP_REM : CODE_LINE_REM;

const NO_LINES: readonly string[] = [];

/** The height of lines in rem. */
export const codeRowsRem = (rows: readonly CodeLineRow[]): number =>
  rows.reduce((height, row) => height + rowRem(row), 0);

export interface CodeLineViewerProps {
  readonly path: string;
  /** The text to color; `rows` of a diff bring their own colors. */
  readonly text?: string | undefined;
  readonly lines?: readonly string[] | undefined;
  readonly rows?: readonly CodeLineRow[] | undefined;
  readonly sensitive?: boolean | undefined;
  readonly targetLine?: number | null | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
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

/** The part of a line's tokens from `start` to `end`. */
function tokensWithin(tokens: TokenizedLine, start: number, end: number): TokenizedLine {
  const within: TokenizedLine[number][] = [];
  let at = 0;
  for (const token of tokens) {
    const text = token.text.slice(Math.max(0, start - at), Math.max(0, end - at));
    if (text) within.push({ ...token, text });
    at += token.text.length;
  }
  return within;
}

function LineText({ row }: { readonly row: CodeLineRow }) {
  if (!row.changed || row.changed[0] === row.changed[1])
    return renderTokenizedLine(row.tokens, row.text);
  const [start, end] = row.changed;
  return (
    <>
      {start > 0 && renderTokenizedLine(tokensWithin(row.tokens, 0, start), "")}
      <mark className="file-peek-line-changed">
        {renderTokenizedLine(tokensWithin(row.tokens, start, end), "")}
      </mark>
      {end < row.text.length &&
        renderTokenizedLine(tokensWithin(row.tokens, end, row.text.length), "")}
    </>
  );
}

const TAB_SIZE = 4;

/** The width of a line in characters; the lines are placed one by one, so none of them widens the view. */
function columnsOf(text: string): number {
  let columns = text.length;
  for (const character of text) {
    if (character === "\t") columns += TAB_SIZE - 1;
    // Han, kana and Hangul take two columns.
    else if (character > "\u2e7f") columns += 1;
  }
  return columns;
}

/** Lines inside a scroll container that may hold more than them. */
export function CodeRows({
  rows,
  scroller,
  top = 0,
}: {
  readonly rows: readonly CodeLineRow[];
  /** Null until it is in the page. */
  readonly scroller: HTMLElement | null;
  /** Where the lines start in the scroll container. */
  readonly top?: number;
}) {
  const rem = useRem();
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    estimateSize: (index) => rowRem(rows[index]) * rem,
    scrollMargin: top,
    overscan: 24,
  });
  useLayoutEffect(() => virtualizer.measure(), [virtualizer, rows, rem]);
  const columns = rows.reduce((longest, { text }) => Math.max(longest, columnsOf(text)), 0);
  return (
    <div
      className="file-peek-code-canvas"
      style={{ height: `${codeRowsRem(rows)}rem`, "--code-columns": columns } as CSSProperties}
    >
      {virtualizer.getVirtualItems().map(({ index, key, start }) => {
        const row = rows[index];
        if (!row) return null;
        return (
          <div
            key={key}
            className="file-peek-code-line"
            data-kind={row.kind}
            data-line-number={row.lineNumber ?? undefined}
            data-target={row.target || undefined}
            style={{ top: start - top }}
          >
            <span aria-hidden="true" className="file-peek-line-num">
              {row.lineNumber ?? row.oldLineNumber}
            </span>
            <span className="file-peek-line-sign">{row.sign === "-" ? "\u2212" : row.sign}</span>
            <span className="file-peek-line-text">
              <LineText row={row} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function CodeLineViewer({
  path,
  text = "",
  lines = NO_LINES,
  rows: diffRows,
  sensitive = false,
  targetLine,
  highlightClient,
  ariaLabel = "File content",
}: CodeLineViewerProps) {
  const rem = useRem();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const highlight = useSyntaxHighlight({
    code: text,
    pathOrLang: path,
    enabled: !diffRows,
    sensitive,
    client: highlightClient,
  });
  const rows = diffRows ?? buildCodeLineRows({ lines, tokensByLine: highlight.tokens, targetLine });

  // Once for each place a link names, so an edit of the file does not take the reader back there.
  const shown = useRef<string>(undefined);
  const place = targetLine ? `${path}\0${targetLine}` : undefined;
  const index = place ? rows.findIndex(({ lineNumber }) => lineNumber === targetLine) : -1;
  useLayoutEffect(() => {
    if (index < 0 || !scroller || shown.current === place) return;
    shown.current = place;
    scroller.scrollTo({
      top:
        codeRowsRem(rows.slice(0, index)) * rem - (scroller.clientHeight - CODE_LINE_REM * rem) / 2,
    });
  }, [scroller, place, index, rows, rem]);

  return (
    <div
      ref={setScroller}
      role="region"
      aria-label={ariaLabel}
      // A focusable region scrolls with the keyboard.
      tabIndex={0}
      className="file-peek-code-scroll"
      data-slot="file-peek-code"
      data-highlight-state={diffRows ? undefined : highlight.state}
    >
      <CodeRows rows={rows} scroller={scroller} />
    </div>
  );
}
