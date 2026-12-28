import type { SidebarActions } from "./sidebar-actions.ts";

/** The same actions, where each one that leads to a page first runs `onChoose`. */
export function choosingActions(actions: SidebarActions, onChoose: () => void): SidebarActions {
  const chosen =
    <Args extends readonly unknown[]>(act: (...args: Args) => void) =>
    (...args: Args) => {
      onChoose();
      act(...args);
    };
  return {
    ...actions,
    openTarget: chosen(actions.openTarget),
    openSpace: chosen(actions.openSpace),
    createSpace: chosen(actions.createSpace),
    createTerminal: chosen(actions.createTerminal),
    openMachine: chosen(actions.openMachine),
    openPage: chosen(actions.openPage),
    selectPage: chosen(actions.selectPage),
    showTerminals: chosen(actions.showTerminals),
  };
}
