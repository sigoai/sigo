import type { ComponentType } from "react";

import type { GalleryId } from "./catalog.ts";

/** A Gallery page: `covers` lists the UI library exports rendered on this page (checked by coverage tests), and `render` draws all states. */
export interface GalleryEntry {
  readonly covers: readonly unknown[];
  readonly render: ComponentType;
}

/** Pages exported by a group file; ids must come from catalog. */
export type GalleryGroup = Partial<Record<GalleryId, GalleryEntry>>;
