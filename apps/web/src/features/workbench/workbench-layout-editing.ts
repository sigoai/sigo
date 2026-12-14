// Layout edit submission for one core workbench: version-guarded mutation, direct-create error copy,
// preview outcomes, retry handling, and the can-split flag. Public `submit` behavior is unchanged.
import type { LayoutIntent } from "@sigo/layout/contract";
import { HTTPError } from "ky";
import { toast } from "sonner";

import {
  directCreateErrorMessage,
  LayoutPreviewChanged,
  LayoutWriteOutcomeUnknown,
} from "./layout-api.ts";
import { directCreateKind } from "./workbench-layout-intent.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";

export type SubmitLayout = (
  intent: LayoutIntent,
  onApplied?: (created?: { tabId?: string; paneId?: string; focusedPaneId?: string }) => void,
  previewVersion?: number,
  onRejected?: () => void,
) => false | undefined;

export interface LayoutEditing {
  submit: SubmitLayout;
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
  } = scene;
  function submit(
    intent: LayoutIntent,
    onApplied?: (created?: { tabId?: string; paneId?: string; focusedPaneId?: string }) => void,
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
        onSuccess: ({ obsolete, createdTabId, createdPaneId, focusedPaneId }) => {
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
          } else if (error instanceof HTTPError && error.response.status === 400)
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
  return { submit, canSplit };
}
