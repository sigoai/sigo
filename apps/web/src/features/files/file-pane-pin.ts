import {
  FilesClientError,
  filesReadPreviewQueryKey,
  filesReadQueryKey,
  type FilesChannelClient,
} from "@sigo/files/client";
import { FILES_PREFETCH_WINDOW_BYTES, type FilesFileKind } from "@sigo/files/contract";
import type { QueryClient } from "@tanstack/react-query";

import { toast } from "../../ui/index.ts";
import {
  joinAbsoluteFilePath,
  type OpenFilePaneOptions,
  type OpenFilePaneTarget,
} from "./file-pane-requests.ts";
import type { FilePeekTarget } from "./file-peek-state.ts";
import type { FileReadDocument } from "./file-read-query.ts";

// Shared pinning orchestration across all 4 triggers (Enter on tree row/Peek, double-click,
// "Open as pane" button, and dragging Peek header onto pane grid, Decision 0081 / SIGO-432):
// rejects binary files before mutating LayoutSnapshot and submits `open-file-pane` on the active workbench.

export type PinFilePaneOutcome = "pinned" | "rejected_binary" | "unavailable";

export interface PinFileTargetOptions {
  readonly target: FilePeekTarget;
  readonly environmentKey: string;
  readonly channelClient: FilesChannelClient;
  readonly queryClient: QueryClient;
  readonly workbenchTarget: () => OpenFilePaneTarget | undefined;
  readonly knownKind?: FilesFileKind | undefined;
  readonly paneOptions?: OpenFilePaneOptions | undefined;
  readonly onPinned?: (() => void) | undefined;
}

async function resolveFileKindForPin(
  target: FilePeekTarget,
  environmentKey: string,
  channelClient: FilesChannelClient,
  queryClient: QueryClient,
  knownKind: FilesFileKind | undefined,
): Promise<{ readonly kind: FilesFileKind } | { readonly error: string }> {
  if (knownKind !== undefined) return { kind: knownKind };

  const cachedDoc = queryClient.getQueryData<FileReadDocument>(
    filesReadQueryKey(environmentKey, target.rootHandle, target.path, target.revision),
  );
  if (cachedDoc) {
    if (cachedDoc.gone) return { error: "Deleted files cannot be opened as a pane." };
    return { kind: cachedDoc.meta.kind };
  }

  const cachedMeta = queryClient.getQueryData<{ readonly kind: FilesFileKind }>(
    filesReadPreviewQueryKey(environmentKey, target.rootHandle, target.path, target.revision),
  );
  if (cachedMeta) return { kind: cachedMeta.kind };

  try {
    const reply = await channelClient.readFile(target.rootHandle, target.path, {
      priority: "pane",
      purpose: "open",
      maxBytes: FILES_PREFETCH_WINDOW_BYTES,
    });
    return { kind: reply.meta.kind };
  } catch (error) {
    if (error instanceof FilesClientError && error.code === "not_found") {
      return { error: "This file was deleted." };
    }
    return { error: "Could not read file before opening as a pane." };
  }
}

/** Verify a file is non-binary and pin it into the active workbench tab as a shared File pane. */
export async function pinFileTargetAsPane({
  target,
  environmentKey,
  workbenchTarget: readWorkbenchTarget,
  channelClient,
  queryClient,
  knownKind,
  paneOptions,
  onPinned,
}: PinFileTargetOptions): Promise<PinFilePaneOutcome> {
  if (!target.rootPath) {
    toast.error("Could not resolve file path for this folder.");
    return "unavailable";
  }

  const workbenchTarget = readWorkbenchTarget();
  const checked = await resolveFileKindForPin(
    target,
    environmentKey,
    channelClient,
    queryClient,
    knownKind,
  );
  if ("error" in checked) {
    toast.error(checked.error);
    return "unavailable";
  }
  if (checked.kind === "binary") {
    toast.error("Binary files cannot be opened as a pane.");
    return "rejected_binary";
  }

  if (
    !workbenchTarget ||
    workbenchTarget !== readWorkbenchTarget() ||
    workbenchTarget.environmentId !== target.environmentId
  ) {
    toast.error("No active workbench pane available.");
    return "unavailable";
  }

  const absolutePath = joinAbsoluteFilePath(target.rootPath, target.path);
  const ok = await workbenchTarget.openFilePane(absolutePath, paneOptions);
  if (!ok) {
    toast.error("Could not open file pane.");
    return "unavailable";
  }
  onPinned?.();
  return "pinned";
}
