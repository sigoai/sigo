import type { BotDocument } from "@sigo/bots/contract";
import { useRef, useState } from "react";

import { Button, Textarea, toast } from "../../ui/index.ts";
import { useBotDocumentDraft } from "./bot-document-drafts.ts";
import type { BotReference } from "./bot-drafts.ts";
import {
  BOT_HOME_BAR_TITLE_CLASS,
  BotHomeCardBar,
  BotHomeCardBody,
  BotHomeDiscardDialog,
  BotHomeUnsavedMarker,
} from "./bot-home-card.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BOT_SETTINGS_TEXT_ACTION_CLASS } from "./bot-settings-section.tsx";

/** Rules is `SOUL.md`, Memory is `MEMORY.md` (decision 0142). */
export function botDocumentTitle(doc: Pick<BotDocument, "kind">): string {
  return doc.kind === "soul" ? "Rules" : "Memory";
}

/**
 * Rules or Memory, one text to write in like a note (DeskBotMaterials `view=rules|memory`). Going
 * back keeps what was typed; only Save changes what the Bot reads.
 */
export function BotDocumentView({
  bot,
  botName,
  doc,
  saving,
  onSaveDocument,
  onBack,
}: {
  readonly bot: BotReference;
  readonly botName: string;
  readonly doc: BotDocument;
  readonly saving: boolean;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onBack: () => void;
}) {
  const draft = useBotDocumentDraft(bot, doc);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const title = botDocumentTitle(doc);

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);

  function save() {
    const { text, saved } = draft;
    void onSaveDocument(doc.kind, text).then(
      () => {
        // The button goes away with the change that it saved. Whoever moved on keeps the keyboard.
        const { activeElement } = document;
        const nobodyMoved =
          !activeElement || activeElement === document.body || activeElement === saveRef.current;
        saved(text);
        if (nobodyMoved) editorRef.current?.focus();
      },
      () => toast.error(`Could not save ${title}. Your text is still here. Try again.`),
    );
  }

  return (
    <>
      <BotHomeCardBar onBack={onBack}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>
          {title}
          {draft.unsaved && (
            <>
              {" "}
              <BotHomeUnsavedMarker />
            </>
          )}
        </h2>
        {draft.unsaved && (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => setConfirmDiscard(true)}
              className={`${BOT_SETTINGS_TEXT_ACTION_CLASS} mr-0`}
            >
              Discard…
            </button>
            <Button
              ref={saveRef}
              type="button"
              size="small"
              variant="primary"
              disabled={saving}
              onClick={save}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </>
        )}
      </BotHomeCardBar>
      <BotHomeCardBody className="pt-0.5 pr-2 pl-4">
        <p className="m-0 mb-2 text-body text-fg-muted">
          {doc.kind === "soul"
            ? `${botName} reads these before every task.`
            : `${botName} adds to this as it learns. You can change or remove anything.`}
        </p>
        {draft.outdated && (
          <p role="status" data-slot="bot-document-outdated" className="m-0 mb-2 text-body text-fg">
            {title} changed after you began to write. Saving replaces it with your text; discarding
            shows the newer one.
          </p>
        )}
        <Textarea
          ref={editorRef}
          data-slot="bot-document-editor"
          aria-label={title}
          value={draft.text}
          onChange={(event) => draft.write(event.target.value)}
          className="-mx-2 field-sizing-content min-h-64 w-auto flex-1 resize-none rounded-row border-0 bg-transparent px-2 py-1 text-body-lg leading-5.5 focus-visible:ring-2 focus-visible:ring-line-focus"
        />
      </BotHomeCardBody>
      <BotHomeDiscardDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        subject={title}
        onDiscard={draft.discard}
      />
    </>
  );
}
