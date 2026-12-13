import type { GalleryGroup } from "../entry.ts";
import { overlayDialogEntries } from "./overlays-dialogs.tsx";
import { overlayFloatingEntries } from "./overlays-floating.tsx";
import { overlayMenuEntries } from "./overlays-menus.tsx";

export const overlayEntries = {
  ...overlayDialogEntries,
  ...overlayFloatingEntries,
  ...overlayMenuEntries,
} satisfies GalleryGroup;
