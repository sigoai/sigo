import { type Accessor, signal, type Signal } from "nsh";

import { toast } from "../ui/index.ts";
import type { ChatAttachments, ChatImageProblem } from "./chat-attachments.ts";
import type { ChatNoticeVm } from "./ChatNotice.tsx";
import { joinSentMessage, splitSentMessage } from "./sent-images.ts";

interface OutgoingMessage {
  readonly text: string;
  /** Attached images it carries, by id; one the user removes meanwhile is left out. */
  readonly images: readonly string[];
  readonly replaceDraft: boolean;
}

export interface ChatOutboxOptions {
  readonly draft: Signal<string>;
  readonly attachments: () => ChatAttachments;
  readonly send: (message: string, replaceDraft: boolean) => void;
  readonly showNotice: (notice: ChatNoticeVm) => void;
  readonly dismissNotice: () => void;
}

export interface ChatOutbox {
  /** A message waits for its images to finish uploading. */
  readonly waiting: Accessor<boolean>;
  /** Sends what the composer holds, or with `replaceDraft` the message the terminal's draft held up. */
  readonly submit: (replaceDraft: boolean) => void;
  /** Sends the waiting message once none of its images is uploading. */
  readonly flush: () => void;
  readonly onSent: () => void;
  readonly onHandedBack: (message: string) => void;
  readonly onImageFailed: (problem: ChatImageProblem, id?: string) => void;
}

/** What was typed after the sent text, which the composer still holds until the send is confirmed. */
function typedSince(draft: string, sent: string): string {
  const typed = draft.trimStart();
  return typed.startsWith(sent) ? typed.slice(sent.length).trimStart() : draft;
}

/** Turns the composer's draft and images into one message, sent once its images are uploaded. */
export function createChatOutbox(options: ChatOutboxOptions): ChatOutbox {
  const { draft } = options;
  const queued = signal<OutgoingMessage | null>(null);
  /** The last message handed to the agent; `Replace and send` repeats it. */
  let delivered: OutgoingMessage | null = null;
  /** Images of a message a failed upload called off: their failures belong to its notice. */
  let calledOff: readonly string[] = [];

  const attached = (message: OutgoingMessage) =>
    options
      .attachments()
      .items()
      .filter((item) => message.images.includes(item.id));

  const flush = () => {
    const message = queued();
    if (!message) return;
    const references = attached(message).map((item) => item.reference);
    const ready = references.filter((reference) => reference !== null);
    if (ready.length < references.length) return;
    queued.set(null);
    const body = joinSentMessage({ images: ready, text: message.text });
    if (body.length === 0) return;
    delivered = message;
    options.send(body, message.replaceDraft);
  };

  const submit = (replaceDraft: boolean) => {
    if (queued()) return;
    const { text, images } =
      replaceDraft && delivered
        ? delivered
        : {
            text: draft().trim(),
            images: options
              .attachments()
              .items()
              .map((item) => item.id),
          };
    calledOff = [];
    const message = { text, images, replaceDraft };
    if (attached(message).some((item) => item.reference === null)) options.dismissNotice();
    queued.set(message);
    flush();
  };

  const onSent = () => {
    if (!delivered) return;
    const { text, images } = delivered;
    delivered = null;
    draft.update((current) => typedSince(current, text));
    options.attachments().clearSent(images);
  };

  // Ahead of anything typed since, on its own line (decision 0119 section 8).
  const onHandedBack = (message: string) => {
    const { images, text } = splitSentMessage(message);
    options.attachments().restore(images);
    draft.update((typed) => [text, typed].filter((part) => part.length > 0).join("\n"));
  };

  const onImageFailed = ({ title, message }: ChatImageProblem, id?: string) => {
    const waiting = queued();
    if (id !== undefined && waiting?.images.includes(id)) {
      queued.set(null);
      calledOff = waiting.images;
    }
    if (id !== undefined && calledOff.includes(id)) {
      options.showNotice({ title: "Your message was not sent", body: message });
    } else {
      toast({ id: "chat-image-failed", title, description: message, tone: "danger" });
    }
  };

  return {
    waiting: () => queued() !== null,
    submit,
    flush,
    onSent,
    onHandedBack,
    onImageFailed,
  };
}
