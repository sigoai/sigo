import { z } from "zod";

import { DESKTOP_COMMAND_IDS, type DesktopCommandId } from "./index.ts";

const pageZoomActions = { in: "in", out: "out", reset: "reset" } as const;
export const desktopPageZoomSchema: z.ZodEnum<typeof pageZoomActions> = z.enum(pageZoomActions);
export type DesktopPageZoom = z.infer<typeof desktopPageZoomSchema>;

type Revision = { document: string; generation: number };
const desktopMenus = {
  app: "app",
  view: "view",
  terminal: "terminal",
  navigation: "navigation",
} as const;
export const desktopMenuSchema: z.ZodEnum<typeof desktopMenus> = z.enum(desktopMenus);
/** Native menu a Command item is placed in: the Sigo app menu, View, Terminal, or Terminal > Navigation. */
export type DesktopMenu = z.infer<typeof desktopMenuSchema>;

/** One native menu item generated from the renderer's Command registry. */
export interface DesktopMenuCommand {
  action: DesktopCommandId;
  menu: DesktopMenu;
  /** Command title for the current state (for example `Expand sidebar`). */
  title: string;
  /** Effective binding labels, primary first; menus show them as text, never as native accelerators. */
  labels: string[];
}

export type DesktopShortcutSnapshot = Revision & {
  scope: "outside" | "workbench" | "terminal" | "local";
  available: DesktopCommandId[];
  /** Native menu Command items in display order; Electron main renders only these. */
  menu: DesktopMenuCommand[];
};
export type DesktopShortcutCommand = Revision & { request: number; action: DesktopCommandId };
export type DesktopShortcutResult = DesktopShortcutCommand & {
  outcome: "executed" | "stale" | "unavailable" | "failed";
};

const action = z.enum(DESKTOP_COMMAND_IDS);
const revision = {
  document: z.uuid(),
  generation: z.int().nonnegative(),
};

export const desktopShortcutSnapshotSchema: z.ZodType<DesktopShortcutSnapshot> = z.strictObject({
  ...revision,
  scope: z.enum(["outside", "workbench", "terminal", "local"]),
  available: z.array(action).max(DESKTOP_COMMAND_IDS.length),
  menu: z
    .array(
      z.strictObject({
        action,
        menu: desktopMenuSchema,
        title: z.string().min(1).max(80),
        labels: z.array(z.string().min(1).max(80)).max(10),
      }),
    )
    .max(DESKTOP_COMMAND_IDS.length),
});

const command = z.strictObject({
  ...revision,
  request: z.int().positive(),
  action,
});

export const desktopShortcutCommandSchema: z.ZodType<DesktopShortcutCommand> = command;
export const desktopShortcutResultSchema: z.ZodType<DesktopShortcutResult> = command.extend({
  outcome: z.enum(["executed", "stale", "unavailable", "failed"]),
});
