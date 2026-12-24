import { SigoLayout } from "sigo-native";

import { spaceIntent, type SpaceRef } from "../../shell/space-ref.ts";
import { toast } from "../../ui/index.ts";

export type WorktreePickerMode = "new" | "open";

/** Opens the worktree picker on a Space, or on the active Space. */
export function openWorktreePicker(mode: WorktreePickerMode, space?: SpaceRef): void {
  const intent = { type: "openWorktreePicker", mode, ...(space && spaceIntent(space)) };
  void SigoLayout.dispatch(JSON.stringify(intent)).catch((error: unknown) => {
    toast({
      title: "Could not list the worktrees of this Space",
      description: error instanceof Error ? error.message : "Check its folder and try again.",
      tone: "danger",
    });
  });
}
