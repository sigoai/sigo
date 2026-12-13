import { computerClient } from "../environment/environment-api.ts";
import { newSpaceTarget, newSpaceUnavailableReason } from "./command-palette.ts";
import type { Computer } from "./computers.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { focusedTerminalCwd, useFocusedTerminal } from "./focused-terminal.ts";
import { useShortcut } from "./shortcuts.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";

/**
 * The `new-space` Command of the palette's computers. New Space targets the filtered computer, or the local computer
 * under "All computers"; within a computer, it prefers the focused terminal's core. One-step creation (SIGO-197): the
 * Space, its first tab, and a shell, starting in the focused terminal's directory on the target computer.
 */
export function usePaletteNewSpace({
  visible,
  filtered,
  selectedSpace,
}: {
  visible: readonly Computer[];
  filtered: boolean;
  selectedSpace: { environmentId: string; coreId: string } | undefined;
}): void {
  const createSpace = useCreateSpaceAction();
  const workbench = useWorkbench();
  const stores = useWorkbenchStores();
  const focus = useFocusedTerminal();
  const spaceHome = newSpaceTarget(visible, filtered, focus, selectedSpace);
  useShortcut("new-space", createSpaceNow, {
    available: !!spaceHome && !createSpace.isPending,
    ...(spaceHome && {
      target: JSON.stringify([spaceHome.directory.environmentId, spaceHome.coreId]),
    }),
    ...(spaceHome
      ? { targetLabel: spaceHome.directory.name || "This computer" }
      : { unavailableReason: newSpaceUnavailableReason(visible, filtered) }),
  });

  function createSpaceNow() {
    if (!spaceHome) return false;
    const { directory, coreId } = spaceHome;
    const environmentId = directory.environmentId;
    return createSpace.create({
      client: computerClient(workbench, environmentId),
      environmentId,
      coreId,
      cwd: focusedTerminalCwd(stores, environmentId, coreId),
    });
  }
}
