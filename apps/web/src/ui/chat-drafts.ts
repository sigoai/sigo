import type { ChatRefusal } from "@sigo/daemon-protocol";

import type { ComposerImage } from "./chat-composer-images.tsx";

// Chat drafts of conversations whose composer is off screen. Memory only: conversation text never reaches browser
// storage, so a reload starts empty.

/** What a composer leaves for the next one on its conversation. */
export interface KeptDraft {
  readonly text: string;
  readonly pastes: ReadonlyMap<number, string>;
  readonly images: readonly ComposerImage[];
  /** Why the last thing done here did not go in. */
  readonly refusal: ChatRefusal | undefined;
}

/** A message that did not go in. */
export type ReturnedMessage = Omit<KeptDraft, "pastes">;

/** One conversation's place in `ChatDrafts`. */
export interface ChatDraftSlot {
  read(): KeptDraft | undefined;
  /** Replaces the draft; an empty one keeps nothing. */
  write(draft: KeptDraft): void;
  /** The composer on screen takes a message that comes back; returns its release. */
  show(take: (message: ReturnedMessage) => void): () => void;
  /** To the composer on screen, else into the draft the next one starts with. */
  giveBack(message: ReturnedMessage): void;
}

export interface ChatDrafts {
  slot(conversation: string): ChatDraftSlot;
  /** Drops every draft and refuses later ones, such as a send that fails after signing out. */
  dispose(): void;
}

/** Text that comes back goes ahead of what was typed since, on its own line. */
export function withTextBack(current: string, text: string): string {
  return current && text ? `${text}\n${current}` : text || current;
}

export function createChatDrafts(): ChatDrafts {
  const drafts = new Map<string, KeptDraft>();
  const shown = new Map<string, (message: ReturnedMessage) => void>();
  let disposed = false;

  function slot(conversation: string): ChatDraftSlot {
    function write(draft: KeptDraft): void {
      if (disposed || (!draft.text && draft.images.length === 0 && !draft.refusal))
        drafts.delete(conversation);
      else drafts.set(conversation, draft);
    }
    return {
      read: () => drafts.get(conversation),
      write,
      show(take) {
        shown.set(conversation, take);
        return () => {
          if (shown.get(conversation) === take) shown.delete(conversation);
        };
      },
      giveBack(message) {
        const take = shown.get(conversation);
        if (take) return take(message);
        const draft = drafts.get(conversation);
        write({
          text: withTextBack(draft?.text ?? "", message.text),
          pastes: draft?.pastes ?? new Map(),
          images: [...message.images, ...(draft?.images ?? [])],
          refusal: message.refusal,
        });
      },
    };
  }

  return {
    slot,
    dispose() {
      disposed = true;
      for (const { images } of drafts.values())
        for (const image of images) URL.revokeObjectURL(image.url);
      drafts.clear();
    },
  };
}
