import type { GalleryGroup } from "../entry.ts";
import { formInputEntries } from "./forms-inputs.tsx";
import { formPickerEntries } from "./forms-pickers.tsx";
import { formToggleEntries } from "./forms-toggles.tsx";

export const formEntries = {
  ...formToggleEntries,
  ...formInputEntries,
  ...formPickerEntries,
} satisfies GalleryGroup;
