import type { BotDocument, BotDocumentKind } from "@sigo/bots/contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

// What was typed into Rules or Memory and not saved. It outlives the panel and the Bot page, but not the document:
// Memory is private to the computer, so it is never written to this device's storage.

interface DocumentDraft {
  readonly environmentId: string;
  readonly botId: string;
  readonly kind: BotDocumentKind;
  readonly text: string;
  /** The saved text that the change was made to. */
  readonly base: string;
}

const drafts = createStore<readonly DocumentDraft[]>(() => [], { register: true });

export interface BotReference {
  readonly environmentId: string;
  readonly botId: string;
}

function isDraftOf(draft: DocumentDraft, { environmentId, botId }: BotReference) {
  return draft.environmentId === environmentId && draft.botId === botId;
}

function writeDraft(bot: BotReference, kind: BotDocumentKind, next: DocumentDraft | undefined) {
  drafts.setState((current) => {
    const others = current.filter((draft) => !(isDraftOf(draft, bot) && draft.kind === kind));
    return next ? [...others, next] : others;
  }, true);
}

export interface BotDocumentDraft {
  readonly text: string;
  readonly unsaved: boolean;
  /** The Bot or another device saved a newer text after the change was begun. */
  readonly outdated: boolean;
  readonly write: (text: string) => void;
  readonly discard: () => void;
  /** After a save: anything typed since then stays unsaved. */
  readonly saved: (text: string) => void;
}

export function useBotDocumentDraft(bot: BotReference, doc: BotDocument): BotDocumentDraft {
  const draft = useStore(drafts, (all) =>
    all.find((candidate) => isDraftOf(candidate, bot) && candidate.kind === doc.kind),
  );
  const unsaved = draft !== undefined && draft.text !== doc.content;
  const write = (text: string) =>
    writeDraft(
      bot,
      doc.kind,
      text === doc.content
        ? undefined
        : { ...bot, kind: doc.kind, text, base: unsaved ? draft.base : doc.content },
    );
  return {
    text: unsaved ? draft.text : doc.content,
    unsaved,
    outdated: unsaved && draft.base !== doc.content,
    write,
    discard: () => writeDraft(bot, doc.kind, undefined),
    saved(text) {
      const now = drafts
        .getState()
        .find((candidate) => isDraftOf(candidate, bot) && candidate.kind === doc.kind);
      if (now) writeDraft(bot, doc.kind, now.text === text ? undefined : { ...now, base: text });
    },
  };
}

/** Which of the Bot's documents have an unsaved change. */
export function useUnsavedBotDocuments(
  bot: BotReference,
  documents: readonly BotDocument[],
): readonly BotDocumentKind[] {
  const all = useStore(drafts, (current) => current);
  return documents
    .filter((doc) =>
      all.some(
        (draft) => isDraftOf(draft, bot) && draft.kind === doc.kind && draft.text !== doc.content,
      ),
    )
    .map((doc) => doc.kind);
}

/** The Bot was deleted, and its unsaved changes with it. */
export function forgetBotDocumentDrafts(bot: BotReference): void {
  drafts.setState((current) => current.filter((draft) => !isDraftOf(draft, bot)), true);
}

/** A revocation takes the changes of that computer; a sign-out, without one, takes them all. */
export function forgetDocumentDraftsOf(environmentId: string | undefined): void {
  drafts.setState(
    (current) =>
      environmentId === undefined
        ? []
        : current.filter((draft) => draft.environmentId !== environmentId),
    true,
  );
}
