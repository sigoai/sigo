import { type Accessor, computed, type Signal, signal } from "nsh";

import { toast } from "../ui/index.ts";
import { type ChatActions, createChatActions } from "./chat-actions.ts";
import {
  type ChatAttachments,
  type ChatImageProblem,
  createChatAttachments,
} from "./chat-attachments.ts";
import type { ChatNoticeVm } from "./ChatNotice.tsx";
import { joinSentMessage, splitSentMessage } from "./sent-images.ts";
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
  readonly onArrived: () => void;
  readonly onOpenTerminal: () => void;
  readonly initialNotice?: ChatNoticeVm;
  /** Takes the place of the agent in fixtures: gets the words, and answers settle at once. */
  readonly fixtureSend?: ((text: string) => void) | undefined;
}

interface OutgoingMessage {
  readonly text: string;
  /** Attached images it carries, by id; one the person removes meanwhile is left out. */
  readonly images: readonly string[];
  /** It was written in the message field, which the sent words then leave. */
  readonly fromDraft: boolean;
}

export interface ChatOutbox extends Pick<
  ChatActions,
  "answering" | "notice" | "dismissNotice" | "stop" | "setConfig"
> {
  readonly draft: Signal<string>;
  /** Images that go ahead of the draft's words; each uploads as soon as it is attached. */
  readonly attachments: ChatAttachments;
  /** A message is on its way, or waits for its images to finish uploading. */
  readonly sending: Accessor<boolean>;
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

/** What was typed after the sent words, which the field still holds until the send is confirmed. */
function typedSince(draft: string, sent: string): string {
  const typed = draft.trimStart();
  return typed.startsWith(sent) ? typed.slice(sent.length).trimStart() : draft;
}

/** What one Chat sends to its agent: messages, answers and decisions, one at a time. */
export function createChatOutbox(input: ChatOutboxInput): ChatOutbox {
  const draft = signal("");
  /** The message that the terminal's own unsent text held up, for `Replace and send`. */
  let heldUp: OutgoingMessage | null = null;
  /** The message that waits for its images. */
  const waiting = signal<{ message: OutgoingMessage; replaceDraft: boolean } | null>(null);
  /** Images of a message that a failed upload called off: their failures belong to its notice. */
  let calledOff: readonly string[] = [];
  const actions = createChatActions({
    session: input.session,
    // Ahead of anything typed since, on its own line (decision 0119 section 8).
    onHandedBack: (message) => {
      const { images, text } = splitSentMessage(message);
      attachments.restore(images);
      draft.update((typed) => [text, typed].filter((part) => part.length > 0).join("\n"));
    },
    onOpenTerminal: input.onOpenTerminal,
    ...(input.initialNotice !== undefined && { initialNotice: input.initialNotice }),
  });
  const { answering } = actions;
  const sending = () => actions.sending() || waiting() !== null;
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

  const deliver = (message: OutgoingMessage, replaceDraft: boolean) => {
    const images = attachments
      .items()
      .filter((image) => message.images.includes(image.id))
      .flatMap((image) => image.reference ?? []);
    const words = joinSentMessage({ images, text: message.text });
    if (words.length === 0) return;
    const done = () => {
      answeredTerminal.set(null);
      heldUp = null;
      if (message.fromDraft) draft.update((current) => typedSince(current, message.text));
      attachments.clearSent(message.images);
      input.onArrived();
    };
    if (input.fixtureSend) {
      input.fixtureSend(words);
      done();
      return;
    }
    heldUp = message;
    void actions.send(words, replaceDraft).then((sent) => {
      if (sent) done();
    });
  };

  /** Whether `message` waits for an image that is still uploading. */
  const uploads = (message: OutgoingMessage) =>
    attachments
      .items()
      .some((image) => image.reference === null && message.images.includes(image.id));

  const flush = () => {
    const next = waiting();
    if (!next || uploads(next.message)) return;
    waiting.set(null);
    deliver(next.message, next.replaceDraft);
  };

  const send = (message: OutgoingMessage, replaceDraft: boolean) => {
    if (sending()) return;
    calledOff = [];
    if (!uploads(message)) {
      deliver(message, replaceDraft);
      return;
    }
    actions.dismissNotice();
    waiting.set({ message, replaceDraft });
  };

  const imageFailed = ({ title, message }: ChatImageProblem, id?: string) => {
    const waitsFor = waiting()?.message.images ?? [];
    if (id !== undefined && waitsFor.includes(id)) {
      waiting.set(null);
      calledOff = waitsFor;
    }
    if (id !== undefined && calledOff.includes(id)) {
      actions.showNotice({ title: "Your message was not sent", body: message });
    } else {
      toast({ id: "chat-image-failed", title, description: message, tone: "danger" });
    }
  };

  const attachments = createChatAttachments({
    session: input.session,
    onSettled: flush,
    onFailed: imageFailed,
  });

  return {
    draft,
    attachments,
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
      const written = {
        text: draft().trim(),
        images: attachments.items().map((image) => image.id),
        fromDraft: true,
      };
      send(replaceDraft && heldUp ? heldUp : written, replaceDraft);
    },
    say: (text) => send({ text, images: [], fromDraft: false }, false),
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
