import { z } from "zod";

/** What one message takes (ADR-0123). The Runtime holds to the same numbers. */
export const MAX_MESSAGE_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES: number = 20 * 1024 * 1024;

/** Decided by the bytes, never by the name. Only an image is ever drawn; a file is only saved. */
export type BotAttachmentKind =
  | { readonly type: "image"; readonly width: number; readonly height: number }
  | { readonly type: "file" };

export type BotAttachmentBytes =
  | { readonly state: "kept" }
  /** The Bot moved, and they are still on the computer it came from. */
  | {
      readonly state: "awaited";
      readonly environmentId: string;
      readonly computerName: string;
    }
  | { readonly state: "removed"; readonly reason: "by_owner" | "no_room" | "not_moved" };

/** An image or a file that came with one message. Only the state of its bytes changes. */
export interface BotAttachment {
  readonly id: string;
  /** As the sender named it: plain text from outside. */
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly kind: BotAttachmentKind;
  readonly bytes: BotAttachmentBytes;
  /** It came with a message that this one quotes or forwards. */
  readonly quoted: boolean;
}

export const botAttachmentSchema: z.ZodType<BotAttachment> = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1),
  mediaType: z.string().min(1),
  size: z.number().int().nonnegative(),
  kind: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("image"),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
    z.object({ type: z.literal("file") }),
  ]),
  bytes: z.discriminatedUnion("state", [
    z.object({ state: z.literal("kept") }),
    z.object({
      state: z.literal("awaited"),
      environmentId: z.string().min(1),
      computerName: z.string().min(1),
    }),
    z.object({
      state: z.literal("removed"),
      reason: z.enum(["by_owner", "no_room", "not_moved"]),
    }),
  ]),
  quoted: z.boolean(),
});

export const SKIPPED_ATTACHMENT_REASONS = [
  "not_accepted",
  "too_large",
  "too_many",
  "not_downloaded",
  "not_permitted",
  "not_readable",
  "not_saved",
] as const;

/** What came with a message and was not taken. It has no id and no bytes. */
export interface SkippedAttachment {
  /** Can be empty. */
  readonly name: string;
  readonly reason: (typeof SKIPPED_ATTACHMENT_REASONS)[number];
}

export const skippedAttachmentSchema: z.ZodType<SkippedAttachment> = z.object({
  name: z.string(),
  reason: z.enum(SKIPPED_ATTACHMENT_REASONS),
});
