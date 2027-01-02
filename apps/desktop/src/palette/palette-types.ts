import { z } from "zod";

import { inboxTargetSchema } from "../inbox/index.ts";

export const DESK_PALETTE_VIEWS = [
  "empty",
  "results",
  "spaces",
  "spaces-switching",
  "actions",
  "inside",
  "pane-name",
  "pane-commands",
  "labels-mixed",
  "labels-similar",
  "labels-long",
  "labels-empty",
] as const;

export type DeskPaletteViewId = (typeof DESK_PALETTE_VIEWS)[number];

/** A text in pieces, each with whether the query was found there. */
export const paletteTextSchema = z.array(z.object({ text: z.string(), hit: z.boolean() }));

export type PaletteTextVm = z.infer<typeof paletteTextSchema>;

export const paletteRowLeadSchema = z.object({
  kind: z.enum(["space", "program", "bot", "icon", "page", "label-dot"]),
  value: z.string(),
  tone: z.number(),
});

export type PaletteRowLeadVm = z.infer<typeof paletteRowLeadSchema>;

export const paletteResultRowSchema = z.object({
  id: z.string(),
  itemKind: z.string(),
  kindLabel: z.string(),
  lead: paletteRowLeadSchema,
  title: paletteTextSchema,
  fullTitle: z.string(),
  /** The labels that a Task was found by, when its title does not hold the whole query. */
  labels: z.array(z.object({ name: z.string(), color: z.string(), text: paletteTextSchema })),
  metaMatch: paletteTextSchema.nullable(),
  meta: z.string(),
  openCountLabel: z.string().nullable(),
  statusDot: z.string().nullable(),
  kbd: z.string().nullable(),
  disabled: z.boolean(),
  current: z.boolean(),
  enterable: z.boolean(),
  targetId: z.string(),
  targetRoute: z.string(),
  inboxTarget: inboxTargetSchema.nullable(),
  /** Pane that shows the terminal in the layout of its computer. */
  paneId: z.string().nullable(),
  /** What `Copy terminal ID` copies: with the Remote machine in front when it runs on one. */
  copyId: z.string().nullable(),
  environmentId: z.string(),
  /** Core of a Space or terminal row. `null` for a terminal of the layout in front. */
  coreId: z.string().nullable(),
  spaceId: z.string().nullable(),
  spaceName: z.string().nullable(),
});

export type PaletteResultRowVm = z.infer<typeof paletteResultRowSchema>;

export const paletteResultGroupSchema = z.object({
  id: z.string(),
  label: z.string(),
  rows: z.array(paletteResultRowSchema),
});

export type PaletteResultGroupVm = z.infer<typeof paletteResultGroupSchema>;

export const paletteScopeChipSchema = z.object({
  key: z.string(),
  label: z.string(),
  aria: z.string(),
});

export type PaletteScopeChipVm = z.infer<typeof paletteScopeChipSchema>;

/** One thing the palette can do now, at its foot. `action` is what a press on it does. */
export const paletteHintSchema = z.object({
  label: z.string(),
  keys: z.array(z.string()),
  action: z.enum(["choose", "actions"]).nullable(),
});

export type PaletteHintVm = z.infer<typeof paletteHintSchema>;

export const paletteQueryResultSchema = z.object({
  placeholder: z.string(),
  listLabel: z.string(),
  chips: z.array(paletteScopeChipSchema),
  groups: z.array(paletteResultGroupSchema),
  defaultSelectedId: z.string(),
  hints: z.array(paletteHintSchema),
});

export type PaletteQueryResultVm = z.infer<typeof paletteQueryResultSchema>;

export type PaletteActionId =
  | "item.open"
  | "item.favorite"
  | "command.run"
  | "space.open"
  | "space.new-tab"
  | "space.rename"
  | "space.open-in-finder"
  | "space.copy-path"
  | "space.new-worktree"
  | "space.open-worktree"
  | "terminal.open"
  | "terminal.open-right"
  | "terminal.rename"
  | "terminal.copy-id"
  | "terminal.close";

export interface PaletteActionRowVm {
  readonly id: PaletteActionId;
  readonly title: string;
  readonly kbd?: string;
}

export type PaletteListEntry =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly label: string;
    }
  | {
      readonly kind: "row";
      readonly key: string;
      readonly row: PaletteResultRowVm;
    };
