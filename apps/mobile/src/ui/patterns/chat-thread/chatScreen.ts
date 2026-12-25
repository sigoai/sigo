import { ChatSpanSchema, createProto, type ChatScreen, type ChatSpan } from "@sigo/daemon-protocol";

/** The lines of an agent's screen with its cursor drawn in: the cell it stands on, in reverse. */
export function screenLines({
  lines,
  cursorLine,
  cursorColumn,
}: ChatScreen): readonly (readonly ChatSpan[])[] {
  return lines.map(({ spans }, index) =>
    index === cursorLine ? withCursor(spans, cursorColumn) : spans,
  );
}

function withCursor(spans: readonly ChatSpan[], column: number): readonly ChatSpan[] {
  const drawn: ChatSpan[] = [];
  let start = 0;
  for (const span of spans) {
    const at = column - start;
    start += span.text.length;
    if (at < 0 || at >= span.text.length) {
      drawn.push(span);
      continue;
    }
    drawn.push(
      { ...span, text: span.text.slice(0, at) },
      { ...span, text: span.text.slice(at, at + 1), inverse: !span.inverse },
      { ...span, text: span.text.slice(at + 1) },
    );
  }
  if (column >= start)
    drawn.push(
      createProto(ChatSpanSchema, { text: " ".repeat(column - start) }),
      createProto(ChatSpanSchema, { text: " ", inverse: true }),
    );
  return drawn.filter(({ text }) => text !== "");
}

/** A span's color as the terminal sends it, 0xRRGGBB. */
export function cssColor(color: number): string {
  return `#${color.toString(16).padStart(6, "0")}`;
}
