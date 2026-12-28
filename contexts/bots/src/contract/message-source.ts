import { z } from "zod";

export type MessageSource =
  | { readonly kind: "trusted_device" }
  | { readonly kind: "chat_account"; readonly label: string }
  | { readonly kind: "untrusted"; readonly label: string };

export const messageSourceSchema: z.ZodType<MessageSource> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trusted_device") }),
  z.object({ kind: z.literal("chat_account"), label: z.string().min(1).max(160) }),
  z.object({ kind: z.literal("untrusted"), label: z.string().max(160) }),
]);
