import type { GalleryId } from "./catalog.ts";
import { accessTokenEntries } from "./entries/access-tokens.tsx";
import { actionEntries } from "./entries/actions.tsx";
import { chatEntries } from "./entries/chat.tsx";
import { formEntries } from "./entries/forms.tsx";
import { layoutEntries } from "./entries/layout.tsx";
import { overlayEntries } from "./entries/overlays.tsx";
import { patternEntries } from "./entries/patterns.tsx";
import { spaceShareEntries } from "./entries/space-share.tsx";
import type { GalleryEntry } from "./entry.ts";

// Merge all groups into the full registry: every id in catalog must have exactly one page; missing pages fail tsc here.
export const GALLERY: Record<GalleryId, GalleryEntry> = {
  ...accessTokenEntries,
  ...actionEntries,
  ...chatEntries,
  ...formEntries,
  ...layoutEntries,
  ...overlayEntries,
  ...patternEntries,
  ...spaceShareEntries,
};
