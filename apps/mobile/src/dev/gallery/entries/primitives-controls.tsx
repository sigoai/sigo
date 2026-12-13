// Gallery: interactive primitives (buttons, inputs, toggles, tabs, sorting).
import type { GalleryEntry } from "../gallery-types.ts";
import { primitiveButtonEntries } from "./primitives-controls-buttons.tsx";
import { primitiveInputEntries } from "./primitives-controls-inputs.tsx";

export const primitiveControlEntries: readonly GalleryEntry[] = [
  ...primitiveButtonEntries,
  ...primitiveInputEntries,
];
