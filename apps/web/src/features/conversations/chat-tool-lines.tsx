import { ChatToolLines } from "../../ui/chat-tool-row.tsx";
import { renderTokenizedLine } from "../../ui/code/code-line-viewer.tsx";
import { useSyntaxHighlight } from "../../ui/code/syntax-highlight-client.ts";
import type { ChatToolLine } from "../../ui/index.ts";

/** A file excerpt in an expanded tool row, coloured by the shared highlighter once it answers (ADR-0039). */
export function HighlightedToolLines({
  lines,
  path,
}: {
  readonly lines: readonly ChatToolLine[];
  readonly path: string;
}) {
  const texts = lines.map((line) => line.parts.map((part) => part.text).join(""));
  // Whatever the agent read may hold secrets: never cache it.
  const highlight = useSyntaxHighlight({
    code: texts.join("\n"),
    pathOrLang: path,
    sensitive: true,
  });
  const tokens = highlight.tokens?.map((line, index) =>
    renderTokenizedLine(line, texts[index] ?? ""),
  );
  return <ChatToolLines lines={lines} tokens={tokens} />;
}
