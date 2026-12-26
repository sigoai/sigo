import type { BotDocument, BotDocumentKind } from "@sigo/bots/contract";
import { useStore } from "@sigo/state/react";

import {
  createBotDrafts,
  readBotDraft,
  useStoredBotDraft,
  writeBotDraft,
  type BotReference,
} from "./bot-drafts.ts";

interface DocumentDraft {
  readonly text: string;
  /** The saved text that the change was made to. */
  readonly base: string;
}

/** What was typed into Rules or Memory and not saved. */
const drafts = createBotDrafts<DocumentDraft>();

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
  const draft = useStoredBotDraft(drafts, bot, doc.kind);
  const unsaved = draft !== undefined && draft.text !== doc.content;
  const store = (next: DocumentDraft | undefined) => writeBotDraft(drafts, bot, doc.kind, next);
  return {
    text: unsaved ? draft.text : doc.content,
    unsaved,
    outdated: unsaved && draft.base !== doc.content,
    write: (text) =>
      store(text === doc.content ? undefined : { text, base: unsaved ? draft.base : doc.content }),
    discard: () => store(undefined),
    saved(text) {
      const now = readBotDraft(drafts, bot, doc.kind);
      if (now) store(now.text === text ? undefined : { ...now, base: text });
    },
  };
}

/** Which of the Bot's documents have an unsaved change. */
export function useUnsavedBotDocuments(
  { environmentId, botId }: BotReference,
  documents: readonly BotDocument[],
): readonly BotDocumentKind[] {
  const all = useStore(drafts, (current) => current);
  return documents
    .filter((doc) =>
      all.some(
        (draft) =>
          draft.environmentId === environmentId &&
          draft.botId === botId &&
          draft.id === doc.kind &&
          draft.value.text !== doc.content,
      ),
    )
    .map((doc) => doc.kind);
}
