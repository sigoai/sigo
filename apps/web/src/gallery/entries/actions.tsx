import type { GalleryGroup } from "../entry.ts";
import { actionButtonEntries } from "./actions-buttons.tsx";
import { actionDisplayEntries } from "./actions-display.tsx";

// Playful actions, controls, and display primitives; split into button and display groups.

export const actionEntries = {
  ...actionButtonEntries,
  ...actionDisplayEntries,
} satisfies GalleryGroup;
