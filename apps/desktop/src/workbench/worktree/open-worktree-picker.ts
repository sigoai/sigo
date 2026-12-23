import { SigoLayout } from "sigo-native";

import { toast } from "../../ui/index.ts";

export type WorktreePickerMode = "new" | "open";

/** Opens the worktree picker on a Space, or on the active Space when `spaceId` is empty. */
export function openWorktreePicker(mode: WorktreePickerMode, spaceId = ""): void {
  const intent = { type: "openWorktreePicker", mode, ...(spaceId ? { spaceId } : {}) };
  void SigoLayout.dispatch(JSON.stringify(intent)).catch(() => {
    toast({
      title: "Could not list the worktrees of this Space. Check its folder and try again.",
      tone: "danger",
    });
  });
}
