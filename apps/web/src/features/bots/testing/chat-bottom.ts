import type { BotChatComposerProps } from "../bot-chat-composer.tsx";
import type { BotMessageImages } from "../use-message-images.ts";
import { iris } from "./iris.ts";

const nothing = () => undefined;

/** The field takes images, and there are none. */
const noImages: BotMessageImages = {
  images: [],
  some: false,
  waiting: false,
  problem: undefined,
  cannotSee: false,
  add: () => false,
  remove: nothing,
  retry: nothing,
  send: () => Promise.resolve(),
};

/** The bottom of the conversation of Iris, whose computer is connected and who asks nothing. */
export const quietBottom: BotChatComposerProps = {
  environmentId: "env_local",
  bot: iris,
  inputRef: { current: null },
  asks: [],
  proposal: undefined,
  tasks: { answer: nothing, outcomeOf: () => ({ state: "arrived" }), hasTerminal: () => false },
  skills: [],
  answering: false,
  stopping: false,
  draft: "",
  changesTo: undefined,
  answerPending: false,
  answerProblem: undefined,
  block: undefined,
  canReadLive: true,
  updatingBot: false,
  computerName: "Studio",
  offlineQueuedCount: 0,
  resetTimeLabel: undefined,
  modelReadiness: undefined,
  claimedWebhookUrl: null,
  onDraftChange: nothing,
  onChangesTo: nothing,
  images: noImages,
  onSend: () => Promise.resolve("sent"),
  onReplyCard: nothing,
  onStop: nothing,
  onAnswerCard: nothing,
  onClaimedWebhookUrlChange: nothing,
  onOpenTerminal: nothing,
  onOpenSettings: nothing,
  onOpenModelSettings: nothing,
  onStartFresh: nothing,
  onOpenOutside: nothing,
  onReplaceKey: nothing,
  onTogglePause: nothing,
  onViewPlans: nothing,
  onMoveToCloud: nothing,
  onMoveToLocal: nothing,
};
