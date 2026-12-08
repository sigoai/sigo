import { z } from "zod";

import {
  getActiveFilesDrag,
  setActiveFilesDrag,
  snapshotAllTerminalControls,
  type ActiveFilesDrag,
} from "../workbench/terminal-pane-targets.ts";
import type { WorkbenchStores } from "../workbench/workbench-stores.tsx";

// Drag-and-drop encoding for dragging files from the Files rail onto a terminal pane (Decision 0045, Decision 0081, SIGO-431).
// Stores payload both in `DataTransfer` (for drop + synthetic tests) and in `terminal-pane-targets` (so panes can
// render the exact relative path during `dragover`, when browsers hide `DataTransfer.getData()`).

export const SIGO_FILES_DRAG_MIME = "application/x-sigo-file-path";

const draggedFilePayloadSchema = z.strictObject({
  environmentId: z.string().min(1),
  rootHandle: z.string().min(1),
  relativePath: z.string().min(1),
  absolutePath: z.string().min(1).optional(),
  name: z.string().min(1),
});

export type DraggedFilePayload = z.infer<typeof draggedFilePayloadSchema>;

export function startFilesRailDrag(
  stores: WorkbenchStores,
  dataTransfer: DataTransfer | null,
  payload: DraggedFilePayload,
): void {
  const controlSnapshots = snapshotAllTerminalControls(stores);
  setActiveFilesDrag(stores, {
    environmentId: payload.environmentId,
    rootHandle: payload.rootHandle,
    relativePath: payload.relativePath,
    ...(payload.absolutePath && { absolutePath: payload.absolutePath }),
    name: payload.name,
    controlSnapshots,
  });
  if (!dataTransfer) return;
  dataTransfer.effectAllowed = "copy";
  dataTransfer.setData(SIGO_FILES_DRAG_MIME, JSON.stringify(payload));
  dataTransfer.setData("text/plain", payload.relativePath);
}

export function endFilesRailDrag(stores: WorkbenchStores): void {
  setActiveFilesDrag(stores, null);
}

export function hasFilesRailDragData(
  stores: WorkbenchStores,
  dataTransfer: DataTransfer | null,
): boolean {
  if (getActiveFilesDrag(stores) !== null) return true;
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(SIGO_FILES_DRAG_MIME);
}

export function readFilesRailDropPayload(
  stores: WorkbenchStores,
  dataTransfer: DataTransfer | null,
): ActiveFilesDrag | null {
  const active = getActiveFilesDrag(stores);
  if (active) return active;
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(SIGO_FILES_DRAG_MIME);
  if (!raw) return null;
  try {
    const parsed = draggedFilePayloadSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    return {
      ...parsed.data,
      controlSnapshots: new Map(),
    };
  } catch {
    // Ignore malformed external drag data.
    return null;
  }
}
