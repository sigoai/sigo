import { MAX_TERMINAL_IMAGE_BYTES, terminalUploadNameSchema } from "@sigo/terminals/contract";

import type { TerminalPaneTargetHandle } from "../workbench/terminal-pane-targets.ts";
import type {
  TerminalControlSnapshot,
  TerminalFileUploadBinding,
} from "../workbench/terminal-session-types.ts";
import { holderDisplayName } from "./files-send-to-terminal.ts";
import { containsFilePathControlCharacter, formatLocalFileDrop } from "./local-file-drop.ts";

type ClipboardUploadFile = {
  kind: "clipboard-file";
  name: string;
  size: number;
  read(): Promise<{ kind: "file"; file: File } | { kind: "too-large" | "unavailable" }>;
};

export type TerminalUploadItem =
  | { kind: "file"; file: File }
  | ClipboardUploadFile
  | { kind: "folder" | "too-large" | "unavailable"; name: string };

export type TerminalFileUploadTarget = Pick<
  TerminalPaneTargetHandle,
  "getControlSnapshot" | "bindFileUpload"
>;

export type TerminalFilePasteHandler = (
  items: readonly TerminalUploadItem[],
  target: TerminalFileUploadTarget | undefined,
  expected: TerminalControlSnapshot | undefined,
) => void;

export type TerminalUploadState =
  | {
      kind: "uploading";
      title: string;
      computer: string;
      received: number;
      finishing: boolean;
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
  const files: (File | ClipboardUploadFile)[] = [];
  for (const item of items) {
    if (item.kind === "file" || item.kind === "clipboard-file") {
      const file = item.kind === "file" ? item.file : item;
      if (file.size > MAX_TERMINAL_IMAGE_BYTES)
        failures.push(fileReadFailure(file.name, "too-large"));
      else if (!terminalUploadNameSchema.safeParse(file.name).success)
        failures.push(`${file.name} has an unsupported filename.`);
      else files.push(file);
    } else if (item.kind === "folder") {
      failures.push(`${item.name}: Folders can only be inserted into terminals on this computer`);
    } else {
      failures.push(fileReadFailure(item.name, item.kind));
    }
  }
  return { files, failures };
}

function fileReadFailure(name: string, reason: "too-large" | "unavailable") {
  return reason === "too-large" ? `${name} exceeds the 8 MiB limit.` : `${name} could not be read.`;
}

export async function uploadFilesIntoTerminal(
  items: readonly TerminalUploadItem[],
  computer: string,
  binding: TerminalFileUploadBinding,
  update: (state: TerminalUploadState) => void,
): Promise<void> {
  if (
    items.some((item) =>
      containsFilePathControlCharacter(item.kind === "file" ? item.file.name : item.name),
    )
  ) {
    return update({
      kind: "failed",
      title: "File drop unavailable",
      detail: "A filename contains a control character.",
    });
  }
  const { files, failures } = prepareUpload(items);
  const details = () => failures.join(" ");
  let total = files.reduce((sum, file) => sum + file.size, 0);
  const uploads = files.length === 1 ? files[0]?.name : `${files.length} files`;
  const paths: string[] = [];
  let received = 0;
  const stopped = () =>
    uploadControlFailure(binding.getControlSnapshot()) ??
    fileUploadFailure("Upload stopped. No paths were inserted.");
  for (const item of files) {
    if (binding.signal.aborted) return update(stopped());
    let fileReceived = 0;
    const progress = (chunkReceived = 0) => {
      fileReceived = chunkReceived;
      const transferred = received + chunkReceived;
      const finishing = transferred === total;
      update({
        kind: "uploading",
        title: finishing ? "Finishing upload" : `Sending ${uploads}`,
        computer,
        finishing,
        received: transferred,
        total,
        detail: details(),
      });
    };
    progress();
    let file: File;
    if (item instanceof File) file = item;
    else {
      const loaded = await item.read().catch(() => ({ kind: "unavailable" }) as const);
      if (binding.signal.aborted) return update(stopped());
      if (loaded.kind !== "file") {
        failures.push(fileReadFailure(item.name, loaded.kind));
        total -= item.size;
        continue;
      }
      file = loaded.file;
    }
    const landing = await binding.upload(file, progress);
    if (binding.signal.aborted || landing.result === "rejected") return update(stopped());
    if (landing.result === "unsupported") {
      return update(fileUploadFailure(`Update Sigo on ${computer} to upload files.`));
    }
    if (landing.result === "done") {
      fileReceived = file.size;
      if (containsFilePathControlCharacter(landing.path)) {
        return update({
          kind: "failed",
          title: "File drop unavailable",
          detail: "An uploaded path contains a control character. No paths were inserted.",
        });
      }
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
  if (result.status === "aborted") {
    if (result.reason === "too_large")
      return update(
        fileUploadFailure(
          "The uploaded paths are too large to insert together. No paths were inserted.",
        ),
      );
    return update(
      uploadControlFailure(binding.getControlSnapshot()) ??
        fileUploadFailure("Terminal control or connection changed. No paths were inserted."),
    );
  }
  update({
    kind: "done",
    title: paths.length === 1 ? "Path inserted" : `${paths.length} paths inserted`,
    detail: details(),
    partial: failures.length > 0,
  });
}
