import {
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  type BotAttachment,
  type BotAttachmentKind,
  type SkippedAttachment,
} from "./attachments.ts";
import type { BotConversationItem } from "./conversation-schemas.ts";

// What a message says about what came with it, in the same words on every device (design decision 0237).

/** The only kind of Attachment that is ever drawn. */
export type BotPicture = BotAttachment & {
  readonly kind: Extract<BotAttachmentKind, { readonly type: "image" }>;
};

export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

const isPicture = (attachment: BotAttachment): attachment is BotPicture =>
  attachment.kind.type === "image";

/** Pictures come first, then files, each in the order of the message. */
export function attachmentParts(attachments: readonly BotAttachment[] | undefined): {
  readonly pictures: readonly BotPicture[];
  readonly files: readonly BotAttachment[];
} {
  const all = attachments ?? [];
  return {
    pictures: all.filter(isPicture),
    files: all.filter((attachment) => !isPicture(attachment)),
  };
}

/** `84 KB`, `1.2 MB`. */
export function attachmentSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const kilobytes = Math.round(bytes / 1024);
  if (kilobytes < 1024) return `${String(kilobytes)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** What stands beside the name of a picture that is open: `1440 x 900`, and its size. */
export function pictureFact({ kind, size }: BotPicture): string {
  return `${String(kind.width)} \u00d7 ${String(kind.height)} \u00b7 ${attachmentSize(size)}`;
}

/** Cuts a long name in the middle, so that its end still says what kind of file it is. */
export function cutAttachmentName(name: string, most: number): string {
  const characters = Array.from(name);
  if (characters.length <= most) return name;
  const end = 12;
  return `${characters.slice(0, most - end - 1).join("")}\u2026${characters.slice(-end).join("")}`;
}

/** The least that a finger or a pointer can press. */
const LEAST_SIDE = 44;

/**
 * The place of a picture that is alone in its message, known before the picture is. It keeps the shape and is never
 * enlarged. Only a very thin picture gets a wider place, which is then filled from the top.
 */
export function pictureSize(picture: PictureSize, most: PictureSize): PictureSize {
  const scale = Math.min(1, most.width / picture.width, most.height / picture.height);
  const side = (length: number) => Math.max(LEAST_SIDE, Math.round(length * scale));
  return { width: side(picture.width), height: side(picture.height) };
}

/** One quiet line. The name is from outside: isolate its direction, or it can turn the words after it around. */
export interface SkippedAttachmentLine {
  readonly name: string;
  readonly text: string;
}

const MEGABYTES = String(MAX_ATTACHMENT_BYTES / (1024 * 1024));

/** Beside one that was not uploaded. */
export const ATTACHMENT_OVER_SIZE: string = `This is over ${MEGABYTES} MB. Choose a smaller one.`;
/** Under all of them. */
export const TOO_MANY_ATTACHMENTS: string = `A message takes up to ${String(MAX_MESSAGE_ATTACHMENTS)} attachments.`;

/** Under all of them, while the words answer something: an answer takes nothing with it. */
export const ATTACHMENTS_NOT_WITH_AN_ANSWER =
  "Attachments do not go with an answer. They wait for your next message.";

/** Under all of them. `waiting`: Send was pressed, and the message goes when they are there. */
export function uploadingAttachments(
  { images, files }: { readonly images: number; readonly files: number },
  waiting: boolean,
): string {
  const count = images + files;
  const kind = files === 0 ? "image" : images === 0 ? "file" : "attachment";
  const uploading = `Uploading ${String(count)} ${kind}${count === 1 ? "" : "s"}`;
  return waiting ? `${uploading}. It is sent when that is done.` : uploading;
}

/** Under a message with images, and above the message field before they are sent. */
export function cannotSeeImages(botName: string): string {
  return `${botName}\u2019s model cannot see images.`;
}

/**
 * The message that says `cannotSeeImages`: the last one of the owner that still has a picture. It is about the model
 * that the Bot has now, so one line is enough, and it goes when the model changes.
 */
export function lastPictureMessage(items: readonly BotConversationItem[]): string | undefined {
  return items.findLast(
    (item) =>
      item.kind === "user_message" &&
      attachmentParts(item.attachments).pictures.some(({ bytes }) => bytes.state !== "removed"),
  )?.id;
}

const VIDEO = /\.(?:3gp|avi|m4v|mkv|mov|mp4|mpe?g|webm|wmv)$/i;
const SOUND = /\.(?:aac|amr|flac|m4a|mp3|oga|ogg|opus|wav)$/i;

/** The names that Sigo gives a computer, within a sentence. Any other is the owner's. */
const COMPUTERS: Readonly<Record<string, string>> = {
  "This computer": "this computer",
  "Cloud computer": "the Cloud computer",
};
const inSentence = (computer: string): string => COMPUTERS[computer] ?? computer;

/** A full disk is the one cause that the owner can end, so nothing else is called that. */
export function outOfSpace(computerName: string): string {
  const name = computerName === "Cloud computer" ? "The Cloud computer" : computerName;
  return `${name} is out of space.`;
}

/** Why the bytes are not on the computer. It stands under the name, or in the place of the size of a file. */
export function missingBytesReason({ bytes }: BotAttachment): string | undefined {
  switch (bytes.state) {
    case "kept":
      return undefined;
    case "awaited":
      return `On its way from ${inSentence(bytes.computerName)}`;
    case "removed":
      return REMOVED[bytes.reason];
  }
}

/** Beside a name: how much it is, or why it is not there. */
export function attachmentFact(attachment: BotAttachment): string {
  return missingBytesReason(attachment) ?? attachmentSize(attachment.size);
}

/** What stands in the place of a picture that this device has not read: why, or when it can. */
export function missingPictureReason(
  picture: BotPicture,
  computer: { readonly name: string; readonly online: boolean },
): string | undefined {
  const reason = missingBytesReason(picture);
  return (
    reason ?? (computer.online ? undefined : `Shows when ${inSentence(computer.name)} is online`)
  );
}

const REMOVED = {
  by_owner: "Removed by you",
  no_room: "Removed to make room",
  not_moved: "Not moved",
} as const;

/** What `Remove` asks once, because the bytes are gone for good (decision 0237). */
export function removeAttachmentQuestion({
  attachment,
  botName,
  computerName,
  own,
}: {
  readonly attachment: BotAttachment;
  readonly botName: string;
  readonly computerName: string;
  /** The owner wrote the message. */
  readonly own: boolean;
}): { readonly title: string; readonly body: string } {
  const [what, after] = isPicture(attachment)
    ? ["picture", "no longer sees"]
    : ["file", "can no longer read"];
  return {
    title: `Remove this ${what}?`,
    body: `It is deleted from ${inSentence(computerName)} for good, and ${botName} ${after} it. ${own ? "Your" : "The"} message stays.`,
  };
}

export const NOT_REMOVED = "Not removed. Check the connection and try again.";

/** Under what was removed, when Sigo could not make sure that the session files of these CLIs lost it too. */
export function copyLeft(agents: readonly string[]): string | undefined {
  if (agents.length === 0) return undefined;
  const whose = agents.length === 1 ? "its" : "their";
  return `${agents.join(" and ")} may keep a copy in ${whose} history.`;
}

function skippedReason(
  { name, reason }: SkippedAttachment,
  botName: string,
  chatApp: string,
  computerName: string,
): string {
  switch (reason) {
    case "not_accepted": {
      const type = VIDEO.test(name) ? "videos" : SOUND.test(name) ? "voice messages" : "this type";
      return `${botName} does not take ${type}.`;
    }
    case "too_large":
      return `It is over ${MEGABYTES} MB.`;
    case "too_many":
      return TOO_MANY_ATTACHMENTS;
    case "not_downloaded":
      return `${chatApp} did not send it.`;
    case "not_permitted":
      return `${chatApp} does not let ${botName} read it.`;
    case "not_saved":
      return `It could not be saved on ${inSentence(computerName)}. Send it again.`;
    case "no_room":
      return outOfSpace(computerName);
  }
}

/** Says what was not added and why. Those after the tenth share one line, the last. */
export function skippedAttachmentLines(
  skipped: readonly SkippedAttachment[] | undefined,
  {
    botName,
    computerName,
    chatApp = "The chat app",
  }: {
    readonly botName: string;
    readonly computerName: string;
    readonly chatApp?: string | undefined;
  },
): readonly SkippedAttachmentLine[] {
  const all = skipped ?? [];
  const lines = all
    .filter(({ reason }) => reason !== "too_many")
    .map((one) => ({
      name: one.name || "One attachment",
      text: `was not added. ${skippedReason(one, botName, chatApp, computerName)}`,
    }));
  const over = all.filter(({ reason }) => reason === "too_many");
  const [first] = over;
  if (!first) return lines;
  const were = over.length === 1 ? "was" : "were";
  return [
    ...lines,
    {
      name: `${String(over.length)} more`,
      text: `${were} not added. ${skippedReason(first, botName, chatApp, computerName)}`,
    },
  ];
}
