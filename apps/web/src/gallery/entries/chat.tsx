import type { GalleryGroup } from "../entry.ts";
import { chatComposeEntries } from "./chat-compose.tsx";
import { chatStreamEntries } from "./chat-stream.tsx";

export const chatEntries = {
  ...chatStreamEntries,
  ...chatComposeEntries,
} satisfies GalleryGroup;
