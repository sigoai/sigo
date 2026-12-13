import type { GalleryGroup } from "../entry.ts";
import { layoutCollectionEntries } from "./layout-collections.tsx";
import { layoutDecisionEntries } from "./layout-decision.tsx";
import { layoutDisplayEntries } from "./layout-display.tsx";
import { layoutPaneEntries } from "./layout-panes.tsx";
import { layoutSidebarEntries } from "./layout-sidebar.tsx";
import { layoutTabEntries } from "./layout-tabs-avatars.tsx";

export const layoutEntries = {
  ...layoutDisplayEntries,
  ...layoutCollectionEntries,
  ...layoutPaneEntries,
  ...layoutSidebarEntries,
  ...layoutTabEntries,
  ...layoutDecisionEntries,
} satisfies GalleryGroup;
