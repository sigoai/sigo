import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";

import { isWorkbench } from "./main-agent.ts";
import type { DesktopWindow } from "./main-services.ts";

export interface WorkbenchIpcGuard {
  assertWorkbench(event: IpcMainEvent | IpcMainInvokeEvent): void;
  focusedWorkbench(event: IpcMainInvokeEvent): DesktopWindow;
}

export function createWorkbenchIpcGuard(
  getWindow: () => DesktopWindow | undefined,
): WorkbenchIpcGuard {
  function assertWorkbench(event: IpcMainEvent | IpcMainInvokeEvent) {
    const window = getWindow();
    if (
      !window ||
      event.sender !== window.view.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !event.senderFrame ||
      !isWorkbench(event.senderFrame.url)
    )
      throw new Error("Invalid local workbench sender.");
  }
  function focusedWorkbench(event: IpcMainInvokeEvent) {
    assertWorkbench(event);
    const current = getWindow();
    if (!current?.view.isFocused()) throw new Error("Workbench window is not focused.");
    return current;
  }
  return { assertWorkbench, focusedWorkbench };
}
