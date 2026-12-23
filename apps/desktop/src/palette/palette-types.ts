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

export const paletteTextSpanSchema = z.object({
  pre: z.string(),
  hit: z.string(),
  post: z.string(),
});

export type PaletteTextSpanVm = z.infer<typeof paletteTextSpanSchema>;

export const paletteRowLeadSchema = z.object({
  kind: z.string(),
  value: z.string(),
  tone: z.number(),
});

export type PaletteRowLeadVm = z.infer<typeof paletteRowLeadSchema>;

export const paletteResultRowSchema = z.object({
  id: z.string(),
  itemKind: z.string(),
  kindLabel: z.string(),
  lead: paletteRowLeadSchema,
  title: paletteTextSpanSchema,
  fullTitle: z.string(),
  metaMatch: paletteTextSpanSchema.nullable(),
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
  environmentId: z.string(),
  /** Core of a Space row. */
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

export const paletteQueryResultSchema = z.object({
  placeholder: z.string(),
  listLabel: z.string(),
  chips: z.array(paletteScopeChipSchema),
  groups: z.array(paletteResultGroupSchema),
  defaultSelectedId: z.string(),
  hintsLeft: z.array(z.string()),
  hintsRight: z.array(z.string()),
});

export type PaletteQueryResultVm = z.infer<typeof paletteQueryResultSchema>;

export interface PaletteActionRowVm {
  readonly id: string;
  readonly title: string;
  readonly kbd?: string;
  readonly destructive?: boolean;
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
