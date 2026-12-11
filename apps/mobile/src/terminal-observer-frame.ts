import { projectFlowRows, type FlowGlyph, type FlowSourceRow } from "@sigo/terminal-vt/flow";
import { encodeRgbColor } from "@sigo/terminal-vt/layout";
import { z } from "zod";

const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const cell = z.object({
  text: z.string().min(1),
  columns: z.union([z.literal(1), z.literal(2)]),
  foreground: color.optional(),
  background: color.optional(),
  style: z.uint32(),
  link: z.string().optional(),
});

const grid = {
  cols: z.int().positive(),
  rows: z.int().positive(),
};
const observerHeader = z.object({ ...grid, layout: z.enum(["flow", "grid", "pending"]) });

const observerFrame = z.object({
  layout: z.literal("flow"),
  screen: z.literal("primary").optional(),
  ...grid,
  fontPoints: z.number().positive().optional(),
  historyTruncated: z.boolean().optional(),
  rowsInHistory: z.array(z.object({ wrapped: z.boolean(), cells: z.array(cell) })),
});
const observerCapture = z.discriminatedUnion("layout", [
  observerFrame,
  z.object({ layout: z.literal("pending"), ...grid }),
]);

export type ObserverFrame = z.infer<typeof observerFrame>;

export function decodeObserverGrid(raw: string | null) {
  if (raw === null) return undefined;
  // Native writes the geometry before the retained history. Only parse the header for resize checks.
  const prefix = raw.slice(0, 256);
  const history = /,\s*"rowsInHistory"\s*:/.exec(prefix);
  const header = history ? `${prefix.slice(0, history.index)}}` : prefix;
  try {
    const result = observerHeader.safeParse(JSON.parse(header));
    return result.success ? result.data : undefined;
  } catch {
    // An unavailable capture leaves the layout callback as the size signal.
    return undefined;
  }
}

export function decodeObserverFrame(raw: string | null) {
  if (raw === null) return undefined;
  try {
    const frame = observerCapture.safeParse(JSON.parse(raw));
    return frame.success ? frame.data : undefined;
  } catch {
    // Failed or incomplete native captures keep the source grid visible.
    return undefined;
  }
}

function packedColor(value: string | undefined): number {
  return value === undefined ? 0 : encodeRgbColor(Number.parseInt(value.slice(1), 16));
}

function addPlainLinks(line: FlowGlyph[], text: string): void {
  const matches = text.matchAll(/https?:\/\/[^\s<>"]+/gi);
  let match = matches.next().value;
  let offset = 0;
  for (const [index, glyph] of line.entries()) {
    while (match && offset >= match.index + match[0].length) match = matches.next().value;
    if (match && offset >= match.index && glyph.link === undefined) {
      line[index] = { ...glyph, link: match[0] };
    }
    offset += glyph.text.length;
  }
}

export function projectObserverFrame(frame: ObserverFrame, columns: number) {
  const source: FlowSourceRow[] = [];
  let line: FlowGlyph[] = [];
  let lineStart = 0;
  for (const row of frame.rowsInHistory) {
    const glyphs = row.cells.map(({ text, columns, style, foreground, background, link }) => ({
      text,
      columns,
      style,
      foreground: packedColor(foreground),
      background: packedColor(background),
      ...(link !== undefined && { link }),
    }));
    source.push({ wrapped: row.wrapped, glyphs });
    for (const glyph of glyphs) line.push(glyph);
    if (row.wrapped) continue;

    const text = line.map((glyph) => glyph.text).join("");
    if (text.includes("://")) {
      addPlainLinks(line, text);
      let offset = 0;
      for (let index = lineStart; index < source.length; index += 1) {
        const row = source[index]!;
        const end = offset + row.glyphs.length;
        source[index] = { wrapped: row.wrapped, glyphs: line.slice(offset, end) };
        offset = end;
      }
    }
    line = [];
    lineStart = source.length;
  }
  return projectFlowRows(source, columns);
}
