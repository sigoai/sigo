// Layout edit submission for one core workbench: version-guarded mutation, direct-create error copy,
// preview outcomes, retry handling, and the can-split flag. Public `submit` behavior is unchanged.
import { LayoutEditRefused } from "@sigo/layout/client";
import type { LayoutIntent, RenamePaneIntent } from "@sigo/layout/contract";
import { toast } from "sonner";

import {
  directCreateErrorMessage,
  LayoutIntentUnsupported,
  LayoutPreviewChanged,
  LayoutWriteOutcomeUnknown,
} from "./layout-api.ts";
import { directCreateKind } from "./workbench-layout-intent.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";

export interface LayoutApplied {
  tabId?: string;
  paneId?: string;
  focusedPaneId?: string;
  /** `end-if-idle` left the terminal running: ask the user first. */
  needsConfirmation?: true;
}

export type SubmitLayout = (
  intent: LayoutIntent,
  onApplied?: (applied?: LayoutApplied) => void,
  previewVersion?: number,
  onRejected?: () => void,
) => false | undefined;

export interface LayoutEditing {
  submit: SubmitLayout;
  renamePane: (intent: RenamePaneIntent) => false | undefined;
  canSplit: boolean;
}

export function useLayoutEditing(scene: WorkbenchScene): LayoutEditing {
  const {
    layout,
    edit,
    disabled,
    submittingRef,
    refreshTerminals,
    refreshLayout,
    focusedNode,
    submitPaneRename,
  } = scene;
  function renamePane(intent: RenamePaneIntent) {
    if (disabled) return false;
    return submitPaneRename(intent, (failure) => {
      if (failure.kind === "obsolete") {
        toast.error("That pane is no longer available.");
      } else if (failure.error instanceof LayoutWriteOutcomeUnknown) {
        toast.error("Could not confirm whether the pane name was saved. Check the current title.");
        refreshLayout();
      } else if (failure.error instanceof LayoutIntentUnsupported) {
        toast.error("The Sigo version on this computer does not support renaming panes.");
      } else {
        toast.error("Could not save the pane name. Please try again.");
      }
    });
  }
  function submit(
    intent: LayoutIntent,
    onApplied?: (applied?: LayoutApplied) => void,
    previewVersion?: number,
    onRejected?: () => void,
  ) {
    if (
      !layout.data ||
      disabled ||
      submittingRef.current ||
      (previewVersion !== undefined && previewVersion !== layout.data.version)
    )
      return false;
    const directKind = directCreateKind(intent);
    submittingRef.current = true;
    edit.mutate(
      {
        version: layout.data.version,
        intent,
        ...(previewVersion !== undefined && { preview: true }),
      },
      {
        onSuccess: ({
          obsolete,
          createdTabId,
          createdPaneId,
          focusedPaneId,
          needsConfirmation,
        }) => {
          if (obsolete) {
            onRejected?.();
            if (directKind === "split") toast.error("The pane to split changed. Please try again.");
            else if (directKind === "tab") toast.error("Target Space is no longer available.");
            else if (previewVersion !== undefined)
              toast.error("Layout target is no longer there. Start the adjustment again.");
            return;
          }
          onApplied?.({
            ...(createdTabId && { tabId: createdTabId }),
            ...(createdPaneId && { paneId: createdPaneId }),
            ...(focusedPaneId && { focusedPaneId }),
            ...(needsConfirmation && { needsConfirmation }),
          });
        },
        onError: (error) => {
          onRejected?.();
          if (directKind) {
            const failure = directCreateErrorMessage(directKind, error);
            toast.error(failure.message);
            if (failure.outcomeUnknown) {
              refreshTerminals();
              refreshLayout();
            }
            return;
          }
          if (previewVersion === undefined) return;
          if (error instanceof LayoutPreviewChanged) toast.error(error.message);
          else if (error instanceof LayoutWriteOutcomeUnknown) {
            toast.error(
              "Could not confirm whether the layout was saved. Check the current layout first.",
            );
            refreshLayout();
          } else if (error instanceof LayoutEditRefused && error.reason === "invalid")
            toast.error("Layout change was invalid and not saved.", {
              description: "Start the adjustment again.",
            });
          else
            toast.error(
              "Could not confirm whether the layout was saved. Check the current layout.",
              {
                description: "Start the adjustment again.",
              },
            );
        },
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  }
  const canSplit = !disabled && focusedNode?.type === "block";
  return { submit, renamePane, canSplit };
}
