import { type Accessor, computed, type Signal, signal } from "nsh";

import { type ChatActions, createChatActions } from "./chat-actions.ts";
import type { ChatNoticeVm } from "./ChatNotice.tsx";
import type { ConversationSnapshotVm, OperationApprovalVm, PermissionPromptVm } from "./types.ts";

export interface ChatOutboxInput {
  readonly terminalId: Accessor<string>;
  /** The open session, or the pane when none is open yet: the native side then answers `not_open`. */
  readonly session: () => string;
  readonly snapshot: Accessor<ConversationSnapshotVm | undefined>;
  readonly initiallyAnswered: boolean;
  /** The approval that this computer's Inbox knows about, when the conversation has none. */
  readonly inboxApproval: Accessor<OperationApprovalVm | null>;
  /** The agent got a message, from the draft or from a button. */
  readonly onArrived: (fromDraft: boolean) => void;
  readonly onOpenTerminal: () => void;
  readonly initialNotice?: ChatNoticeVm;
  /** Takes the place of the agent in fixtures: gets the words, and answers settle at once. */
  readonly fixtureSend?: ((text: string) => void) | undefined;
}

export interface ChatOutbox extends Pick<
  ChatActions,
  "sending" | "answering" | "notice" | "dismissNotice" | "stop" | "setConfig"
> {
  readonly draft: Signal<string>;
  readonly permission: Accessor<PermissionPromptVm | null>;
  readonly approval: Accessor<OperationApprovalVm | null>;
  /** A question was answered here, and no message went out after it. */
  readonly answered: Accessor<boolean>;
  readonly sendDraft: (replaceDraft: boolean) => void;
  /** Sends these words and leaves the draft alone. */
  readonly say: (words: string) => void;
  readonly answer: (entryId: string, keys: readonly string[], label: string) => void;
  readonly decide: (requestId: string, decision: "approve" | "decline") => void;
}

/** What one Chat sends to its agent: messages, answers and decisions, one at a time. */
export function createChatOutbox(input: ChatOutboxInput): ChatOutbox {
  const draft = signal("");
  /** Words that the terminal's own unsent text held up, for `Replace and send`. */
  const heldUp = signal("");
  const actions = createChatActions({
    session: input.session,
    // Ahead of anything typed since, on its own line (decision 0119 section 8).
    onHandedBack: (text) =>
      draft.update((typed) => (typed.length > 0 ? `${text}\n${typed}` : text)),
    onOpenTerminal: input.onOpenTerminal,
    ...(input.initialNotice !== undefined && { initialNotice: input.initialNotice }),
  });
  const { sending, answering } = actions;
  const answeredTerminal = signal<string | null>(
    input.initiallyAnswered ? input.terminalId() : null,
  );
  const fixturePermission = signal<PermissionPromptVm | undefined>(undefined);
  const fixtureApproval = signal<OperationApprovalVm | undefined>(undefined);

  const answered = () => answeredTerminal() === input.terminalId();
  const permission = computed<PermissionPromptVm | null>(() => {
    const current = fixturePermission() ?? input.snapshot()?.activePermission ?? null;
    // The settled card tells about another device (decision 0092). Here the person knows.
    return current?.settled && answered() ? null : current;
  });
  const approval = computed<OperationApprovalVm | null>(
    () => fixtureApproval() ?? input.snapshot()?.activeApproval ?? input.inboxApproval(),
  );

  const send = (text: string, replaceDraft: boolean, fromDraft: boolean) => {
    if (text.length === 0 || sending()) return;
    const done = () => {
      answeredTerminal.set(null);
      heldUp.set("");
      if (fromDraft) draft.set("");
      input.onArrived(fromDraft);
    };
    if (input.fixtureSend) {
      input.fixtureSend(text);
      done();
      return;
    }
    heldUp.set(text);
    void actions.send(text, replaceDraft).then((sent) => {
      if (sent) done();
    });
  };

  return {
    draft,
    sending,
    answering,
    notice: actions.notice,
    dismissNotice: actions.dismissNotice,
    stop: actions.stop,
    setConfig: actions.setConfig,
    permission,
    approval,
    answered,
    sendDraft: (replaceDraft) => {
      const typed = draft().trim();
      const text = replaceDraft ? heldUp() : typed;
      send(text, replaceDraft, text === typed);
    },
    say: (words) => send(words, false, false),
    answer: (entryId, keys, label) => {
      if (answering()) return;
      const terminalId = input.terminalId();
      if (input.fixtureSend) {
        const current = permission();
        if (current) fixturePermission.set({ ...current, settled: true, settledLabel: label });
        answeredTerminal.set(terminalId);
        return;
      }
      void actions.answer(entryId, keys, label).then((done) => {
        if (done) answeredTerminal.set(terminalId);
      });
    },
    decide: (requestId, decision) => {
      if (answering()) return;
      if (input.fixtureSend) {
        const current = approval();
        if (!current) return;
        const state = decision === "approve" ? "approved" : "declined";
        fixtureApproval.set({ ...current, state, decidedBy: "This computer" });
        return;
      }
      actions.decideApproval(requestId, decision);
    },
  };
}
