import { InitialTile, initialTileTone } from "../ui/index.ts";

/** Monogram tile: letter and four-tone palette are derived from the terminal/Space name (same algorithm as Inbox and desktop). */
export function TerminalTile({ label, size = "md" }: { label: string; size?: "sm" | "md" }) {
  const first = label.codePointAt(0);
  const letter = first === undefined ? "" : String.fromCodePoint(first).toUpperCase();
  return <InitialTile letter={letter} tone={initialTileTone(label)} size={size} />;
}
