import { EnvironmentRequestUnsent } from "@sigo/daemon-protocol";
import {
  LayoutEditConflicted,
  LayoutEditRefused,
  LayoutEditUnconfirmed,
} from "@sigo/layout/client";

import { PaneMoveIncomplete, SpaceCloseIncomplete } from "./core-layout.ts";

/** What went wrong with an edit of the tabs, and what to do now. */
export function layoutFailure(error: unknown): string {
  if (error instanceof SpaceCloseIncomplete)
    return "The last step failed. Use Undo to restore the closed tabs.";
  if (error instanceof PaneMoveIncomplete)
    return "The pane shows in both tabs, because the last step failed. Close it in one of them.";
  if (error instanceof EnvironmentRequestUnsent)
    return "The computer is out of reach, so nothing changed. Try again when it is back.";
  if (error instanceof LayoutEditUnconfirmed)
    return "The computer did not confirm the change. Look at the tabs before you try again.";
  if (error instanceof LayoutEditConflicted)
    return "Another device kept changing the tabs, so nothing changed. Try again.";
  if (error instanceof LayoutEditRefused && error.reason === "denied")
    return "This browser may not change the tabs of this computer.";
  return "The computer could not do it, so nothing changed. Try again.";
}
