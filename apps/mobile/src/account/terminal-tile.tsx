import { SpaceTile, spaceTileTone } from "../ui/index.ts";

/** Monogram tile: letter and four-tone palette are derived from the terminal/Space name (same algorithm as Inbox and desktop). */
export function TerminalTile({ label }: { label: string }) {
  const first = label.codePointAt(0);
  const letter = first === undefined ? "" : String.fromCodePoint(first).toUpperCase();
  return <SpaceTile letter={letter} tone={spaceTileTone(label)} />;
}
