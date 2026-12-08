import { z } from "zod";

import { DESKTOP_MENU_ACTIONS, type DesktopMenuAction } from "./index.ts";

const pageZoomActions = { in: "in", out: "out", reset: "reset" } as const;
export const desktopPageZoomSchema: z.ZodEnum<typeof pageZoomActions> = z.enum(pageZoomActions);
export type DesktopPageZoom = z.infer<typeof desktopPageZoomSchema>;

type Revision = { document: string; generation: number };
export type DesktopShortcutSnapshot = Revision & {
  scope: "outside" | "workbench" | "terminal" | "local";
  available: DesktopMenuAction[];
  sidebarCollapsed: boolean;
  confirmed: DesktopMenuAction[];
  bindings?: { action: DesktopMenuAction; labels: string[] }[] | undefined;
};
export type DesktopShortcutCommand = Revision & { request: number; action: DesktopMenuAction };
export type DesktopShortcutResult = DesktopShortcutCommand & {
  outcome: "executed" | "stale" | "unavailable" | "failed";
};

const action = z.enum(DESKTOP_MENU_ACTIONS.map(({ id }) => id));
const revision = {
  document: z.uuid(),
  generation: z.int().nonnegative(),
};

export const desktopShortcutSnapshotSchema: z.ZodType<DesktopShortcutSnapshot> = z.strictObject({
  ...revision,
  scope: z.enum(["outside", "workbench", "terminal", "local"]),
  available: z.array(action).max(DESKTOP_MENU_ACTIONS.length),
  sidebarCollapsed: z.boolean(),
  confirmed: z.array(action).max(DESKTOP_MENU_ACTIONS.length),
  bindings: z
    .array(z.strictObject({ action, labels: z.array(z.string().min(1).max(80)).max(10) }))
    .max(DESKTOP_MENU_ACTIONS.length)
    .optional(),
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
