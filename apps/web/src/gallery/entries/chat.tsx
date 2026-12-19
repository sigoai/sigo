import type { GalleryGroup } from "../entry.ts";
import { chatBackgroundEntries } from "./chat-background.tsx";
import { chatComposeEntries } from "./chat-compose.tsx";

export const chatEntries = {
  ...chatBackgroundEntries,
  ...chatComposeEntries,
} satisfies GalleryGroup;
