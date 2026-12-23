import { type Accessor, computed, type Signal, signal } from "nsh";
import { SigoChat } from "sigo-native";

import type { ConversationSnapshotVm, OperationApprovalVm, PermissionPromptVm } from "./types.ts";

export interface ChatOutboxInput {
  readonly terminalId: Accessor<string>;
  readonly sessionId: () => string | undefined;
  readonly snapshot: Accessor<ConversationSnapshotVm | undefined>;
  readonly initiallyAnswered: boolean;
  /** The approval that this computer's Inbox knows about, when the conversation has none. */
  readonly inboxApproval: Accessor<OperationApprovalVm | null>;
  /** The agent got a message, from the draft or from a button. */
  readonly onArrived: (fromDraft: boolean) => void;
  /** Takes the place of the agent in fixtures: gets the words, and answers settle at once. */
  readonly fixtureSend?: ((text: string) => void) | undefined;
}

export interface ChatOutbox {
  readonly draft: Signal<string>;
  readonly sending: Accessor<boolean>;
  readonly answering: Accessor<boolean>;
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

function arrived(raw: string): boolean {
  const outcome: unknown = JSON.parse(raw);
  return typeof outcome === "object" && outcome !== null && "ok" in outcome && outcome.ok === true;
}

/** What one Chat sends to its agent: messages, answers and decisions, one at a time. */
export function createChatOutbox(input: ChatOutboxInput): ChatOutbox {
  const draft = signal("");
  /** Words that the terminal's own unsent text held up, for `Replace and send`. */
  const heldUp = signal("");
  const sending = signal(false);
  const answering = signal(false);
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
    const sessionId = input.sessionId();
    if (!sessionId) return;
    sending.set(true);
    heldUp.set(text);
    void SigoChat.sendMessage(sessionId, text, replaceDraft)
      .then((raw) => {
        if (raw.trim() === '"sent"') done();
      })
      .finally(() => sending.set(false));
  };

  return {
    draft,
    sending,
    answering,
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
      const sessionId = input.sessionId();
      if (!sessionId) return;
      answering.set(true);
      void SigoChat.answerPermission(sessionId, entryId, JSON.stringify(keys), label)
        .then((raw) => {
          if (arrived(raw)) answeredTerminal.set(terminalId);
        })
        .finally(() => answering.set(false));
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
      answering.set(true);
      void SigoChat.decideOperationApproval(requestId, decision).finally(() =>
        answering.set(false),
      );
    },
  };
}
