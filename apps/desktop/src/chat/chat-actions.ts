import { type Accessor, signal } from "nsh";
import { SigoChat, SigoInbox } from "sigo-native";

import {
  isDecided,
  type OperationApprovalDecision,
  type OperationApprovalVm,
} from "../inbox/index.ts";
import {
  parseAnswerOutcome,
  parseConfigOutcome,
  parseSendOutcome,
  parseStopOutcome,
} from "./action-outcomes.ts";
import type { ChatNoticeVm } from "./ChatNotice.tsx";

/** Shown when the native side rejects an action, so nobody knows whether the agent got it. */
const UNCONFIRMED = {
  title: "This may not have reached the agent",
  message: "Check the terminal.",
};

const DECISION_UNKNOWN = {
  title: "Could not confirm the decision",
  message: "Check the Request before trying again.",
};

export interface ChatActionsOptions {
  /** The open session, or the pane when none is open yet: the native side then answers `not_open`. */
  readonly session: () => string;
  /** Stop came before the answer: the message goes back to the composer. */
  readonly onHandedBack: (text: string) => void;
  readonly onOpenTerminal: () => void;
  readonly initialNotice?: ChatNoticeVm;
}

export interface ChatActions {
  readonly sending: Accessor<boolean>;
  readonly answering: Accessor<boolean>;
  /** Why the last failed action did not happen; stays until dismissed or a later action works. */
  readonly notice: Accessor<ChatNoticeVm | null>;
  readonly showNotice: (notice: ChatNoticeVm) => void;
  readonly dismissNotice: () => void;
  /** Whether the agent got the message. */
  readonly send: (text: string, replaceDraft: boolean) => Promise<boolean>;
  /** Whether the agent got the answer. */
  readonly answer: (entryId: string, keys: readonly string[], label: string) => Promise<boolean>;
  readonly decideApproval: (
    approval: OperationApprovalVm,
    decision: OperationApprovalDecision,
  ) => void;
  readonly stop: () => void;
  readonly setConfig: (configId: string, value: string) => void;
}

/** Runs what a Chat pane asks of its agent and keeps the notice about what did not happen. */
export function createChatActions(options: ChatActionsOptions): ChatActions {
  const sending = signal(false);
  const answering = signal(false);
  const stopping = signal(false);
  const notice = signal<ChatNoticeVm | null>(options.initialNotice ?? null);

  const fail = ({ title, message }: { readonly title: string; readonly message: string }) =>
    notice.set({
      title,
      body: message,
      action: { label: "Open terminal", onPress: options.onOpenTerminal },
    });

  const attempt = async <Outcome>(
    call: () => Promise<string>,
    parse: (json: string) => Outcome,
  ): Promise<Outcome | undefined> => {
    try {
      return parse(await call());
    } catch {
      // A rejected call or an unreadable reply says nothing about whether the agent got it.
      fail(UNCONFIRMED);
      return undefined;
    }
  };

  const send = async (text: string, replaceDraft: boolean) => {
    if (sending()) return false;
    sending.set(true);
    const outcome = await attempt(
      () => SigoChat.sendMessage(options.session(), text, replaceDraft),
      parseSendOutcome,
    );
    sending.set(false);
    if (outcome?.status === "failed") fail(outcome);
    if (outcome?.status !== "sent") return false;
    notice.set(null);
    return true;
  };

  const answer = async (entryId: string, keys: readonly string[], label: string) => {
    if (answering()) return false;
    answering.set(true);
    const outcome = await attempt(
      () => SigoChat.answerPermission(options.session(), entryId, JSON.stringify(keys), label),
      parseAnswerOutcome,
    );
    answering.set(false);
    if (outcome?.status === "failed") fail(outcome);
    if (outcome?.status !== "answered") return false;
    notice.set(null);
    return true;
  };

  const decideApproval = async (
    approval: OperationApprovalVm,
    decision: OperationApprovalDecision,
  ) => {
    if (answering()) return;
    answering.set(true);
    const state = await attempt(
      () => SigoInbox.decideOperationApproval(approval.environmentId, approval.id, decision),
      (reported) => reported,
    );
    answering.set(false);
    if (state === undefined) return;
    // The card shows a state that it knows, also `expired` or the decision of someone else.
    if (isDecided(state)) notice.set(null);
    else fail(DECISION_UNKNOWN);
  };

  const stop = async () => {
    if (stopping()) return;
    stopping.set(true);
    const outcome = await attempt(() => SigoChat.stopTurn(options.session()), parseStopOutcome);
    stopping.set(false);
    if (outcome?.status === "failed") fail(outcome);
    if (outcome?.status !== "stopped") return;
    notice.set(null);
    if (outcome.handedBack !== null) options.onHandedBack(outcome.handedBack);
  };

  const setConfig = async (configId: string, value: string) => {
    const outcome = await attempt(
      () => SigoChat.setConfig(options.session(), configId, value),
      parseConfigOutcome,
    );
    if (outcome?.status === "failed") fail(outcome);
    if (outcome?.status === "set") notice.set(null);
  };

  return {
    sending,
    answering,
    notice,
    showNotice: (next) => notice.set(next),
    dismissNotice: () => notice.set(null),
    send,
    answer,
    decideApproval: (approval, decision) => void decideApproval(approval, decision),
    stop: () => void stop(),
    setConfig: (configId, value) => void setConfig(configId, value),
  };
}
