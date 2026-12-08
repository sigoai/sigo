import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { readJsonFile } from "./json-file.ts";

export const DESIGN_DIR = "docs/design";

/** A switchable board attribute: an entry in `data-props` whose editor is enum or boolean. */
export type BoardAxis = { name: string; options: string[] };

export type BoardGroup = (typeof BOARD_GROUPS)[number];

export type Board = {
  /** Board file name, without `.dc.html`. */
  name: string;
  file: string;
  title: string;
  group: BoardGroup | undefined;
  axes: BoardAxis[];
  /** Values of the `theme` attribute (e.g. dark / light); empty when the board has no theme attribute, meaning only one appearance. */
  themes: string[];
  /** Board size on the canvas (`canvas.json` w × h); used when capturing comparison screenshots. */
  size: { width: number; height: number } | undefined;
};

/** Group order in the design index; groups are decided by the canvas.json title prefix. */
export const BOARD_GROUPS = [
  "Foundations",
  "Shared components",
  "Desktop / Web",
  "iOS",
  "iOS states",
  "iPad / Android",
  "Brand",
] as const;

const GROUP_BY_PREFIX: [string, BoardGroup][] = [
  ["Foundations", "Foundations"],
  ["Component ·", "Shared components"],
  ["Desktop ·", "Desktop / Web"],
  ["Web ·", "Desktop / Web"],
  ["iOS ·", "iOS"],
  ["State ·", "iOS states"],
  ["iPad ·", "iPad / Android"],
  ["Android ·", "iPad / Android"],
  ["Brand ·", "Brand"],
];

/**
 * Board attributes that are not part of the component itself: they are excluded from the state matrix and the component Props mapping table.
 * Light/dark themes are guaranteed by the L1 tokens and the root class name, and every implementation supports both.
 * Names starting with `$` are canvas metadata (e.g. `$preview`).
 */
export function isBoardMetaProp(name: string): boolean {
  return name.startsWith("$") || name === "theme";
}

const propSchema = z.union([
  z.object({ editor: z.literal("enum"), options: z.array(z.string()).min(1) }),
  z.object({ editor: z.literal("boolean") }),
  z.object({ editor: z.unknown() }),
]);
const dataPropsSchema = z.record(z.string(), z.unknown());
const canvasSchema = z.object({
  boards: z.record(
    z.string(),
    z.object({
      title: z.string(),
      w: z.number().positive().optional(),
      h: z.number().positive().optional(),
    }),
  ),
});

const ENTITIES: Record<string, string> = {
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
};

/** Reads a board's `data-props` (the canvas attribute editor definition); returns an empty object when absent, throws when the JSON is invalid. */
export function readDataProps(html: string): unknown {
  const match = /data-props=(?:'([^']*)'|"([^"]*)")/.exec(html);
  const raw = match?.[1] ?? match?.[2];
  if (raw === undefined) return {};
  return JSON.parse(raw.replace(/&(?:quot|#39|apos|lt|gt|amp);/g, (entity) => ENTITIES[entity]!));
}

function themesOf(props: Record<string, unknown>): string[] {
  const theme = propSchema.safeParse(props["theme"]);
  return theme.success && theme.data.editor === "enum" && "options" in theme.data
    ? theme.data.options
    : [];
}

function axesOf(props: Record<string, unknown>): BoardAxis[] {
  const axes: BoardAxis[] = [];
  for (const [name, value] of Object.entries(props)) {
    if (isBoardMetaProp(name)) continue;
    const prop = propSchema.safeParse(value);
    if (!prop.success) continue;
    if (prop.data.editor === "enum" && "options" in prop.data) {
      axes.push({ name, options: prop.data.options });
    } else if (prop.data.editor === "boolean") {
      axes.push({ name, options: ["true", "false"] });
    }
  }
  return axes;
}

export function groupOf(title: string): BoardGroup | undefined {
  return GROUP_BY_PREFIX.find(([prefix]) => title.startsWith(prefix))?.[1];
}

/** Reads all boards, their titles and state matrices; inputs that cannot be understood are recorded in problems instead of throwing. */
export function readBoards(root: string): { boards: Board[]; problems: string[] } {
  const dir = join(root, DESIGN_DIR);
  const problems: string[] = [];
  let titles: Record<string, { title: string; w?: number | undefined; h?: number | undefined }> =
    {};
  const canvas = readJsonFile(root, `${DESIGN_DIR}/canvas.json`, canvasSchema);
  if (canvas.status === "ok") titles = canvas.data.boards;
  else if (canvas.status === "missing") problems.push(`Missing ${DESIGN_DIR}/canvas.json`);
  else problems.push(...canvas.problems);

  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".dc.html"))
    .toSorted();
  const boards = files.map((file): Board => {
    const name = file.slice(0, -".dc.html".length);
    let axes: BoardAxis[] = [];
    let themes: string[] = [];
    try {
      const props = dataPropsSchema.safeParse(readDataProps(readFileSync(join(dir, file), "utf8")));
      if (props.success) {
        axes = axesOf(props.data);
        themes = themesOf(props.data);
      } else problems.push(`${file} data-props is not an object`);
    } catch {
      problems.push(`${file} data-props is not valid JSON`);
    }
    const title = titles[file]?.title;
    if (title === undefined) problems.push(`canvas.json has no title for ${file}`);
    const group = title === undefined ? undefined : groupOf(title);
    if (title !== undefined && group === undefined) {
      problems.push(
        `${file} title "${title}" has a prefix not in the known groups (${GROUP_BY_PREFIX.map(([prefix]) => prefix).join(", ")})`,
      );
    }
    const w = titles[file]?.w;
    const h = titles[file]?.h;
    return {
      name,
      file,
      title: title ?? name,
      group,
      axes,
      themes,
      size: w !== undefined && h !== undefined ? { width: w, height: h } : undefined,
    };
  });
  return { boards, problems };
}
