import type { ReactNode } from "react";

/** One state of a component: label lists variant/state values and render uses fixed fixtures only. */
export interface GalleryState {
  readonly label: string;
  readonly render: () => ReactNode;
}

/** All states for a component. `component` must match an export from `ui/index.ts` (checked by the coverage test). */
export interface GalleryEntry {
  readonly component: string;
  readonly states: readonly GalleryState[];
}

export interface GalleryGroup {
  readonly key: string;
  readonly label: string;
  readonly entries: readonly GalleryEntry[];
}
