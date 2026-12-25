import type { ComposerImage } from "./chat-composer-images.tsx";
import type { ChatNotice } from "./chat-notice.tsx";

// Chat drafts of conversations whose composer is off screen. Memory only: conversation text never reaches browser
// storage, so a reload starts empty.

/** What a composer leaves for the next one on its conversation: the text, its long pastes, and its images. */
export interface KeptDraft {
  readonly text: string;
  readonly pastes: ReadonlyMap<number, string>;
  readonly images: readonly ComposerImage[];
}

/** One conversation's place in `ChatDrafts`. */
export interface ChatDraftSlot {
  read(): KeptDraft | undefined;
  /** Replaces the draft; an empty one keeps nothing. */
  write(draft: KeptDraft): void;
  /** The composer on screen takes text that comes back; returns its release. */
  show(take: (text: string) => void): () => void;
  /** Text that did not go out: to the composer on screen, else into the draft the next one starts with. */
  giveBack(text: string): void;
  /** The last action that did not go through, also when it failed after Chat left the screen. */
  readonly notice: () => ChatNotice | undefined;
  readonly notify: (notice: ChatNotice | undefined) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface ChatDrafts {
  slot(conversation: string): ChatDraftSlot;
  /** Drops every draft and refuses later ones, such as a send that fails after signing out. */
  dispose(): void;
}

/** Text that comes back goes ahead of what was typed since, on its own line. */
export function withTextBack(current: string, text: string): string {
  return current ? `${text}\n${current}` : text;
}

export function createChatDrafts(): ChatDrafts {
  const drafts = new Map<string, KeptDraft>();
  const shown = new Map<string, (text: string) => void>();
  const notices = new Map<string, ChatNotice>();
  const listeners = new Set<() => void>();
  let disposed = false;

  function slot(conversation: string): ChatDraftSlot {
    function write(draft: KeptDraft): void {
      if (disposed || (!draft.text && draft.images.length === 0)) drafts.delete(conversation);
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
      giveBack(text) {
        const take = shown.get(conversation);
        if (take) return take(text);
        const draft = drafts.get(conversation);
        write({
          text: withTextBack(draft?.text ?? "", text),
          pastes: draft?.pastes ?? new Map(),
          images: draft?.images ?? [],
        });
      },
      notice: () => notices.get(conversation),
      notify(notice) {
        if (notice && !disposed) notices.set(conversation, notice);
        else notices.delete(conversation);
        for (const listener of listeners) listener();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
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
      notices.clear();
    },
  };
}
