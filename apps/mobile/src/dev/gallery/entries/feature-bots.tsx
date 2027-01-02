// Feature Gallery entries for Mobile Bots & Settings model-access flows
// (`IOSAddProvider`, `IOSModels`, and `IOSBotChat` `sheet=settings`).
// Named `feature-*.tsx` so `gallery-coverage.test.ts` distinguishes feature surfaces from `ui/index.ts` primitives while `design:check` discovers them.
import type { GalleryEntry } from "../gallery-types.ts";
import { aboutGalleryEntries } from "./feature-bots-about.tsx";
import { addProviderGalleryEntry } from "./feature-bots-add-provider.tsx";
import { botAnsweringGalleryEntry } from "./feature-bots-answering.tsx";
import { attachmentGalleryEntries } from "./feature-bots-attachments.tsx";
import { botModelSectionGalleryEntry } from "./feature-bots-bot-model.tsx";
import { chatAppsGalleryEntry } from "./feature-bots-chat-apps.tsx";
import {
  botChatGalleryEntry,
  botConversationGalleryEntry,
  botNowGalleryEntry,
} from "./feature-bots-chat.tsx";
import {
  botConnectorsGalleryEntry,
  connectorCardGalleryEntry,
} from "./feature-bots-connectors.tsx";
import { botFreshStartGalleryEntry } from "./feature-bots-fresh-start.tsx";
import { botsListGalleryEntry } from "./feature-bots-list.tsx";
import { modelsScreenGalleryEntry } from "./feature-bots-models.tsx";
import { newBotGalleryEntry } from "./feature-bots-new-bot.tsx";
import { outsideGalleryEntries } from "./feature-bots-outside.tsx";
import { pictureTrayGalleryEntry } from "./feature-bots-picture-tray.tsx";
import { botProposalChatGalleryEntry, botProposalGalleryEntry } from "./feature-bots-proposal.tsx";
import { routineGalleryEntry } from "./feature-bots-routine.tsx";
import { lendingGalleryEntries } from "./lending.tsx";

export const botFeatureEntries: readonly GalleryEntry[] = [
  botsListGalleryEntry,
  botChatGalleryEntry,
  botConversationGalleryEntry,
  botNowGalleryEntry,
  addProviderGalleryEntry,
  modelsScreenGalleryEntry,
  botModelSectionGalleryEntry,
  newBotGalleryEntry,
  botFreshStartGalleryEntry,
  botConnectorsGalleryEntry,
  connectorCardGalleryEntry,
  chatAppsGalleryEntry,
  ...lendingGalleryEntries,
  ...aboutGalleryEntries,
  ...outsideGalleryEntries,
  ...attachmentGalleryEntries,
  pictureTrayGalleryEntry,
  routineGalleryEntry,
  botAnsweringGalleryEntry,
  botProposalGalleryEntry,
  botProposalChatGalleryEntry,
];
