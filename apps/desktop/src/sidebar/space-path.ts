import type { SidebarSpaceSliceVm } from "sigo-native";

/**
 * Resolves the folder path of a Space: its Git checkout root, or the folder it was opened in.
 * Returns `null` when the core reports neither. Every Space path action (Copy path,
 * Reveal in Finder, `space.copy-path`) reads the path from here.
 */
export function resolveSpacePath(
  space: Pick<SidebarSpaceSliceVm, "checkoutPath" | "folder">,
): string | null {
  return space.checkoutPath?.trim() || space.folder.trim() || null;
}
