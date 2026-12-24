import type { PasteResult } from "./contract.ts";
import { MAX_TERMINAL_IMAGE_BYTES } from "./image-paste-contract.ts";

export class ImagePasteFailure extends Error {}

/** What the user reads when an image does not reach the terminal, on every client. */
export const terminalImageNotice = {
  unavailable:
    "Could not upload image. The terminal connection is not ready or does not support image paste.",
  changed: "Could not paste image. The terminal state changed; please try again.",
  tooLarge: "Could not upload image. Images must be 8 MiB or smaller.",
  empty: "Could not upload image. The clipboard image is empty.",
  invalid: "Could not upload image. Use a PNG, JPEG, GIF or WebP image.",
  lost: "The connection was lost before the image was uploaded. Paste the image again.",
  controlLost:
    "The image was not uploaded because control moved elsewhere. Take control, then paste the image again.",
  hidden: "The image was not uploaded because the terminal was hidden. Paste the image again.",
  unreadable: "Could not read the image. Paste or drop it again.",
  otherFile: "Only images can be added to the terminal here. Use a PNG, JPEG, GIF or WebP image.",
  failed: "Could not finish uploading the image. Paste it again.",
  unsent: "The image was not added to the terminal. Paste it again.",
  pathInvalid: "Image uploaded, but the path returned by the remote machine cannot be pasted.",
  /** The path may be in the terminal already, so pasting again could add it twice. */
  unknown: "Could not confirm whether the image path was delivered. Check the terminal first.",
};

/** Pre-upload size check (shared by HTTP and data channel). */
export function checkTerminalImageSize(size: number): void {
  if (size > MAX_TERMINAL_IMAGE_BYTES) throw new ImagePasteFailure(terminalImageNotice.tooLarge);
  if (!size) throw new ImagePasteFailure(terminalImageNotice.empty);
}

/**
 * Result of a data-channel paste record (ADR-0028, SIGO-288) -> maps to the same feedback as HTTP upload:
 * returns written / unsent depending on whether the path was written; upload, format, or path errors throw {@link ImagePasteFailure} (matching HTTP copy).
 */
export function terminalImagePasteResult(result: PasteResult): "written" | "unsent" {
  switch (result) {
    case "done":
      return "written";
    case "rejected":
      return "unsent";
    case "unsupported":
      throw new ImagePasteFailure(terminalImageNotice.unavailable);
    case "invalid":
      throw new ImagePasteFailure(terminalImageNotice.invalid);
    case "path_invalid":
      throw new ImagePasteFailure(terminalImageNotice.pathInvalid);
    case "failed":
      throw new ImagePasteFailure(terminalImageNotice.failed);
  }
}
export {
  MountUplink,
  type TakeAnswer,
  type UplinkImage,
  type UplinkReceipt,
} from "./mount-uplink.ts";

export {
  ReconnectInput,
  reconnectInputNotice,
  type ReconnectInputFailure,
} from "./reconnect-input.ts";

export { InboxResume } from "./inbox-resume.ts";

export * from "./client/proto-inbox.ts";
export { terminalPreviewsTopic, type TerminalPreviews } from "./client/previews-topic.ts";
export {
  readFinishedScreen,
  removeScratch,
  rerunTerminal,
  summonScratch,
} from "./client/terminal-rpc.ts";

export {
  cachedInboxSnapshotSchema,
  hydrateOfflineInboxEntry,
  MAX_INBOX_SNAPSHOT_BYTES,
  MAX_INBOX_SNAPSHOT_ENTRIES,
  MAX_INBOX_SNAPSHOT_TITLE_LENGTH,
  OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION,
  offlineInboxValue,
  readOfflineInbox,
  serializeBoundedInboxSnapshot,
} from "./offline-inbox.ts";

export { followOfflineInbox } from "./offline-inbox-topic.ts";

export {
  openProtoTerminalRecordsStream,
  terminalRecordsStreamOptions,
} from "./client/terminal-records.ts";
