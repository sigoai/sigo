// What is written into Rules and Memory on this phone (decision 0220). It is saved when the text is left, and a notice
// offers Undo, so there is no Save. Only a text that somebody else changed meanwhile asks first.
import type { BotDocument, BotDocumentKind } from "@sigo/bots/contract";
import { useEffect, useState } from "react";

import { BOT_HOME_TITLES } from "./use-bot-home.ts";

const NOTICE_MS = 5_000;

export interface BotDocumentDraft {
  readonly text: string;
  readonly saving: boolean;
  /** The Bot or another device saved a newer text after the change was begun. */
  readonly outdated: boolean;
  readonly write: (text: string) => void;
  /** Saves what was changed, unless a newer text is there. */
  readonly leave: () => void;
  readonly keepMine: () => void;
  readonly takeNewer: () => void;
}

export interface BotDocumentNotice {
  readonly text: string;
  readonly action?: { readonly label: "Undo" | "Try again"; readonly onPress: () => void };
}

interface Written {
  /** The saved text that the change was made to. */
  readonly from: string;
  readonly text: string;
  readonly saving?: boolean;
}

export function botDocumentTitle(kind: BotDocumentKind): string {
  return BOT_HOME_TITLES[kind === "soul" ? "rules" : "memory"];
}

/** Kept for as long as the chat is open, so a text that was not saved is still there. */
export function useBotDocuments(
  documents: readonly BotDocument[],
  onSave: (kind: BotDocumentKind, content: string) => Promise<void>,
): {
  readonly draftOf: (kind: BotDocumentKind) => BotDocumentDraft;
  readonly notice: BotDocumentNotice | undefined;
} {
  const [written, setWritten] = useState<Partial<Record<BotDocumentKind, Written>>>({});
  const [notice, setNotice] = useState<BotDocumentNotice>();
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(undefined), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Changes what is written now, which can be newer than what this render shows. */
  function change(kind: BotDocumentKind, next: (now: Written | undefined) => Written | undefined) {
    setWritten(({ [kind]: now, ...others }) => {
      const changed = next(now);
      return changed ? { ...others, [kind]: changed } : others;
    });
  }

  async function undo(kind: BotDocumentKind, before: string) {
    setNotice(undefined);
    try {
      await onSave(kind, before);
      setNotice({ text: "Undone" });
    } catch {
      setNotice({ text: `Not undone. Your change is still in ${botDocumentTitle(kind)}.` });
    }
  }

  async function save(kind: BotDocumentKind, before: string, text: string) {
    const title = botDocumentTitle(kind);
    change(kind, (now) => now && { ...now, saving: true });
    try {
      await onSave(kind, text);
      // What was typed while it was saved is still unsaved.
      change(kind, (now) =>
        now && now.text !== text ? { from: text, text: now.text } : undefined,
      );
      setNotice({
        text: `${title} saved`,
        action: { label: "Undo", onPress: () => void undo(kind, before) },
      });
    } catch {
      change(kind, (now) => now && { ...now, saving: false });
      setNotice({
        text: `${title} not saved. Your text is still here.`,
        action: { label: "Try again", onPress: () => void save(kind, before, text) },
      });
    }
  }

  function draftOf(kind: BotDocumentKind): BotDocumentDraft {
    const content = documents.find((doc) => doc.kind === kind)?.content ?? "";
    const own = written[kind];
    const unsaved = own !== undefined && own.text !== content;
    const saving = own?.saving === true;
    const outdated = unsaved && !saving && own.from !== content;
    const keep = () => {
      if (unsaved && !saving) void save(kind, content, own.text);
    };
    return {
      text: own?.text ?? content,
      saving,
      outdated,
      write: (text) => change(kind, (now) => ({ from: content, ...now, text })),
      leave: () => {
        if (!outdated) keep();
      },
      keepMine: keep,
      takeNewer: () => change(kind, () => undefined),
    };
  }

  return { draftOf, notice };
}
