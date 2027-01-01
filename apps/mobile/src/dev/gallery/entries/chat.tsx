// Gallery: chat composite components. Messages, timestamps, and reactions come from fixed fixtures.
import type { GalleryEntry } from "../gallery-types.ts";
import { agentPageEntries } from "./chat-agent-page.tsx";
import { agentRequestGalleryEntries } from "./chat-agent-requests.tsx";
import { botNowGalleryEntry, botReplyGalleryEntry } from "./chat-bot-reply.tsx";
import { chatCompositeEntries } from "./chat-entries-composite.tsx";
import { chatPrimitiveEntries } from "./chat-entries-primitives.tsx";
import { reviewCardGalleryEntries } from "./chat-review-cards.tsx";
import { chatStateEntries } from "./chat-thread-states.tsx";

export const chatEntries: readonly GalleryEntry[] = [
  ...chatCompositeEntries,
  ...reviewCardGalleryEntries,
  ...agentRequestGalleryEntries,
  botReplyGalleryEntry,
  botNowGalleryEntry,
  ...chatStateEntries,
  ...agentPageEntries,
  ...chatPrimitiveEntries,
];
