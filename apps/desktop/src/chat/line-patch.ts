import { type ChatLine, LINE } from "./chat-state.ts";

const SIGNS: Readonly<Record<number, string>> = { [LINE.added]: "+", [LINE.removed]: "-" };

const without = (lines: readonly string[], sign: string) =>
  lines.filter((line) => !line.startsWith(sign)).length;

/** The lines of a change as the unified patch that File Peek draws. */
export function patchOf(path: string, lines: readonly ChatLine[]): string {
  const hunks: { readonly start: number; readonly lines: string[] }[] = [];
  let hunk: (typeof hunks)[number] | undefined;
  for (const { kind, text, number } of lines) {
    if (kind === LINE.head || kind === LINE.quiet) {
      hunk = undefined;
      continue;
    }
    if (!hunk) {
      hunk = { start: Math.max(1, number), lines: [] };
      hunks.push(hunk);
    }
    hunk.lines.push(`${SIGNS[kind] ?? " "}${text}`);
  }
  const name = path.replace(/^\//, "");
  return [
    `--- a/${name}`,
    `+++ b/${name}`,
    ...hunks.flatMap(({ start, lines: all }) =>
      [`@@ -${start},${without(all, "+")} +${start},${without(all, "-")} @@`].concat(all),
    ),
  ].join("\n");
}
