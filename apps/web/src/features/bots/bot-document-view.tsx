import type { BotDocument } from "@sigo/bots/contract";
import { useEffect, useRef } from "react";

import { Button, cn, Textarea } from "../../ui/index.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import {
  BOT_HOME_BAR_ACTION_CLASS,
  BOT_HOME_BAR_TITLE_CLASS,
  BOT_HOME_FILE_TAG_CLASS,
  BotHomeCardBar,
  BotHomeCardBody,
  BotHomeUnsavedMarker,
} from "./bot-home-card.tsx";

/** Rules is `SOUL.md`, Memory is `MEMORY.md` (decision 0142). */
export function botDocumentTitle(doc: BotDocument): string {
  return doc.kind === "soul" ? "Rules" : "Memory";
}

/**
 * Document view of Bot home (DeskBotMaterials `view=rules|memory`): the card bar holds Back, the
 * title with its file name, "Unsaved" while the draft differs, and Save; the body is one full-height
 * mono editor with a note under it. Back with unsaved changes asks before discarding them.
 */
export function BotDocumentView({
  doc,
  botName,
  draft,
  saving,
  onDraftChange,
  onSave,
  onBack,
}: {
  readonly doc: BotDocument;
  readonly botName: string;
  readonly draft: string;
  readonly saving: boolean;
  readonly onDraftChange: (draft: string) => void;
  readonly onSave: () => void;
  readonly onBack: () => void;
}) {
  const title = botDocumentTitle(doc);
  const dirty = draft !== doc.content;
  const editor = useRef<HTMLElement>(null);
  const desktopHost = useDesktopHost();
  useEffect(() => {
    if (!desktopHost || !dirty) return;
    const onClose = (event: Event) => {
      const tab = editor.current?.closest<HTMLElement>('[data-slot="desktop-web-tab"]');
      if (tab && event instanceof CustomEvent && tab.dataset.tabId === event.detail) {
        event.preventDefault();
      }
    };
    window.addEventListener("sigo:before-close-web-surface", onClose);
    return () => window.removeEventListener("sigo:before-close-web-surface", onClose);
  }, [desktopHost, dirty]);
  return (
    <>
      <BotHomeCardBar
        backLabel="Back to Materials"
        onBack={onBack}
        dirty={dirty}
        discardSubject={title}
      >
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>
          {title} <span className={BOT_HOME_FILE_TAG_CLASS}>{doc.fileName}</span>
          {dirty && (
            <>
              {" "}
              <BotHomeUnsavedMarker />
            </>
          )}
        </h2>
        <Button
          type="button"
          size="small"
          variant="primary"
          disabled={saving || !dirty}
          onClick={onSave}
          className={BOT_HOME_BAR_ACTION_CLASS}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </BotHomeCardBar>
      <BotHomeCardBody className="pb-3">
        <section ref={editor} aria-label={`Edit ${title}`} className="flex min-h-0 flex-1 flex-col">
          <label className="flex min-h-0 flex-1 flex-col">
            <span className="sr-only">{doc.fileName} contents</span>
            <Textarea
              data-slot="bot-document-editor"
              value={draft}
              onChange={(event) => onDraftChange(event.target.value)}
              className={cn(
                "field-sizing-fixed min-h-64 flex-1 resize-none px-3 py-2.25 font-mono text-body-sm",
                "focus-visible:ring-2 focus-visible:ring-line-focus",
              )}
            />
          </label>
          <p className="m-0 mt-2 px-1 text-label text-fg-subtle">
            {doc.kind === "soul"
              ? `${botName} reads these rules before every task.`
              : `${botName} adds notes as it learns. Your edits are kept.`}
          </p>
        </section>
      </BotHomeCardBody>
    </>
  );
}
