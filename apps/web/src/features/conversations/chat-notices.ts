import type {
  ConversationAnswerFailure,
  ConversationConfigFailure,
  ConversationImageFailure,
  ConversationSendFailure,
  ConversationStopFailure,
} from "@sigo/conversations/contract";
import {
  CHAT_ANSWER_FAILURE_COPY,
  CHAT_CONFIG_FAILURE_COPY,
  CHAT_IMAGE_FAILURE_COPY,
  CHAT_SEND_FAILURE_COPY,
  CHAT_STOP_FAILURE_COPY,
} from "@sigo/conversations/headless";

import type { ChatNotice } from "../../ui/index.ts";

// What Chat says about an action that did not go through (ChatThread board: sendFailed, answerFailed, stopFailed,
// settingFailed). "May not have arrived" is only for an outcome nobody knows; a refusal says so and gives its reason.

/** The connection was lost before the answer; the next notice, or a message that went through, replaces it. */
export const CHECKING_NOTICE: ChatNotice = {
  title: "Checking that your message arrived",
  detail: "The connection was lost while it was sent. It is not sent a second time.",
};

export function sendNotice(reason: ConversationSendFailure): ChatNotice {
  if (reason === "unknown")
    return {
      title: "Your message may not have arrived",
      detail: "Check the terminal before you send it again.",
    };
  return { title: "Your message was not sent", detail: CHAT_SEND_FAILURE_COPY[reason] };
}

export function answerNotice(reason: ConversationAnswerFailure): ChatNotice {
  if (reason === "unknown")
    return {
      title: "Your answer may not have arrived",
      detail: "Check the terminal before you answer again.",
    };
  return { title: "Your answer was not sent", detail: CHAT_ANSWER_FAILURE_COPY[reason] };
}

export function stopNotice(reason: ConversationStopFailure): ChatNotice {
  if (reason === "not_stopped")
    return { title: "Stop did not take effect", detail: "The agent is still working." };
  return { title: "Stop did not take effect", detail: CHAT_STOP_FAILURE_COPY[reason] };
}

export function settingNotice(reason: ConversationConfigFailure): ChatNotice {
  if (reason === "failed")
    return {
      title: "The agent did not take that setting",
      detail: "You can change it in the terminal.",
    };
  return { title: "The setting did not change", detail: CHAT_CONFIG_FAILURE_COPY[reason] };
}

export function imageNotice(reason: ConversationImageFailure): ChatNotice {
  return { title: "The image was not attached", detail: CHAT_IMAGE_FAILURE_COPY[reason] };
}
