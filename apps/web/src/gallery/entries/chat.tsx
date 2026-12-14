import type { GalleryGroup } from "../entry.ts";
import { chatBackgroundEntries } from "./chat-background.tsx";
import { chatComposeEntries } from "./chat-compose.tsx";
import { chatStreamEntries } from "./chat-stream.tsx";

export const chatEntries = {
  ...chatStreamEntries,
  ...chatBackgroundEntries,
  ...chatComposeEntries,
} satisfies GalleryGroup;
