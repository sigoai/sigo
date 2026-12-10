import { MAX_TERMINAL_IMAGE_BYTES, terminalUploadNameSchema } from "@sigo/terminals/contract";

import type {
  TerminalControlSnapshot,
  TerminalFileUploadBinding,
} from "../workbench/terminal-session-types.ts";
import { holderDisplayName } from "./files-send-to-terminal.ts";
import { formatLocalFileDrop } from "./local-file-drop.ts";

export type TerminalUploadItem =
  | { kind: "file"; file: File }
  | { kind: "folder"; name: string }
  | { kind: "unavailable"; name: string };

export type TerminalUploadState =
  | {
      kind: "uploading";
      title: string;
      computer: string;
      received: number;
      total: number;
      detail: string;
    }
  | { kind: "inserting"; title: string; computer: string; total: number; detail: string }
  | { kind: "done" | "failed" | "unknown"; title: string; detail: string; partial?: boolean };

/** Read the protected drag items synchronously while the drop event is active. */
export function readTerminalUploadDrop(transfer: DataTransfer): TerminalUploadItem[] {
  const items = Array.from(transfer.items).filter((item) => item.kind === "file");
  if (!items.length) return Array.from(transfer.files, (file) => ({ kind: "file", file }));
  return items.map((item) => {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) return { kind: "folder", name: entry.name };
    const file = item.getAsFile();
    return file ? { kind: "file", file } : { kind: "unavailable", name: entry?.name ?? "File" };
  });
}

export function fileUploadFailure(detail: string): TerminalUploadState {
  return { kind: "failed", title: "Could not insert paths", detail };
}

export function uploadControlFailure(
  control: TerminalControlSnapshot | undefined,
): TerminalUploadState | undefined {
  if (control?.owner !== "other") return undefined;
  const holder = holderDisplayName(control.holder) ?? "Another device";
  return fileUploadFailure(`${holder} just took control of this terminal. No paths were inserted.`);
}

function prepareUpload(items: readonly TerminalUploadItem[]) {
  const failures: string[] = [];
  const files: File[] = [];
  for (const item of items) {
    if (item.kind === "folder") {
      failures.push(`${item.name}: Folders can only be inserted into terminals on this computer`);
    } else if (item.kind === "unavailable") {
      failures.push(`${item.name} could not be read.`);
    } else if (item.file.size > MAX_TERMINAL_IMAGE_BYTES) {
      failures.push(`${item.file.name} exceeds the 8 MiB limit.`);
    } else if (!terminalUploadNameSchema.safeParse(item.file.name).success) {
      failures.push(`${item.file.name} has an unsupported filename.`);
    } else {
      files.push(item.file);
    }
  }
  return { files, failures };
}

export async function uploadFilesIntoTerminal(
  items: readonly TerminalUploadItem[],
  computer: string,
  binding: TerminalFileUploadBinding,
  update: (state: TerminalUploadState) => void,
): Promise<void> {
  const { files, failures } = prepareUpload(items);
  const details = () => failures.join(" ");
  let total = files.reduce((sum, file) => sum + file.size, 0);
  const uploads = files.length === 1 ? files[0]?.name : `${files.length} files`;
  const paths: string[] = [];
  let received = 0;
  for (const file of files) {
    let fileReceived = 0;
    const progress = (chunkReceived = 0) => {
      fileReceived = chunkReceived;
      update({
        kind: "uploading",
        title: `Sending ${uploads}`,
        computer,
        received: received + chunkReceived,
        total,
        detail: details(),
      });
    };
    progress();
    const landing = await binding.upload(file, progress);
    if (binding.signal.aborted || landing.result === "rejected") {
      return update(
        uploadControlFailure(binding.getControlSnapshot()) ??
          fileUploadFailure("Upload stopped. No paths were inserted."),
      );
    }
    if (landing.result === "unsupported") {
      return update(fileUploadFailure(`Update Sigo on ${computer} to upload files.`));
    }
    if (landing.result === "done") {
      fileReceived = file.size;
      if (formatLocalFileDrop([landing.path])) paths.push(landing.path);
      else failures.push(`${file.name} was uploaded, but its path cannot be inserted.`);
    } else failures.push(`${file.name} could not be uploaded to ${computer}.`);
    total -= file.size - fileReceived;
    received += fileReceived;
  }
  const text = formatLocalFileDrop(paths);
  if (!text) return update(fileUploadFailure(details() || "Choose files to upload."));
  update({ kind: "inserting", title: "Inserting paths", computer, total, detail: details() });
  const result = await binding.insert(text);
  if (result.status === "unknown") {
    return update({
      kind: "unknown",
      title: "Path may have been inserted",
      detail: "Check the terminal command line before trying again.",
    });
  }
  if (result.status === "aborted")
    return update(
      uploadControlFailure(binding.getControlSnapshot()) ??
        fileUploadFailure("Terminal control or connection changed. No paths were inserted."),
    );
  update({
    kind: "done",
    title: paths.length === 1 ? "Path inserted" : `${paths.length} paths inserted`,
    detail: details(),
    partial: failures.length > 0,
  });
}
