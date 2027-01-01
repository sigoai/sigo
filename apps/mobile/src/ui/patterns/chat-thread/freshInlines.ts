// The newest words of an answer come out of the gray (BotReply board, design decision 0272).
import type { ChatBlock } from "./chatMarkdown.ts";
import type { ChatInline } from "./chatMarkdownInlines.ts";

/** How much of its color new text has, from the newest words to the oldest of them. */
const FADES = [0.32, 0.51, 0.71, 0.9] as const;

/** A piece of text. `strength` is there while it is not in full color. */
export type FadedInline = ChatInline & { readonly strength?: number };

/** Splits the last `count` code units of a text from the rest, in pieces that fade more the newer they are. */
export function fadeInlines(inlines: readonly ChatInline[], count: number): readonly FadedInline[] {
  if (count <= 0) return inlines;
  const size = Math.max(1, Math.ceil(count / FADES.length));
  const faded: FadedInline[] = [];
  let passed = 0;
  for (const inline of inlines.toReversed()) {
    let end = inline.text.length;
    while (end > 0 && passed < count) {
      const step = Math.floor(passed / size);
      const taken = Math.min(end, (step + 1) * size - passed, count - passed);
      faded.push({
        ...inline,
        text: inline.text.slice(end - taken, end),
        strength: FADES[step] ?? 1,
      });
      end -= taken;
      passed += taken;
    }
    if (end > 0) faded.push({ ...inline, text: inline.text.slice(0, end) });
  }
  return faded.toReversed();
}

/** The text at the end of a block, which is where new words come. Code and tables stand in full color at once. */
export function lastInlines(block: ChatBlock): readonly ChatInline[] | undefined {
  switch (block.kind) {
    case "heading":
    case "paragraph":
    case "quote":
      return block.inlines;
    case "list":
      return block.items.at(-1)?.inlines;
    default:
      return undefined;
  }
}

/** `color` is a hex color of the palette. */
export function withStrength(color: string, strength: number): string {
  const alpha = Math.round(strength * 255);
  return `${color}${alpha.toString(16).padStart(2, "0")}`;
}
