import type { BotDocument } from "@sigo/bots/contract";
import { useEffect, useEffectEvent } from "react";

import { Textarea, toast } from "../../ui/index.ts";
import { useBotDocumentDraft } from "./bot-document-drafts.ts";
import { BotDocumentMenu } from "./bot-document-menu.tsx";
import type { BotReference } from "./bot-drafts.ts";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar, BotHomeCardBody } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import type { SaveBotDocumentFn } from "./bot-materials-import.ts";
import { BOT_SETTINGS_PILL_ACTION_CLASS } from "./bot-settings-section.tsx";

/** Rules is `SOUL.md`, Memory is `MEMORY.md` (decision 0142). */
export function botDocumentTitle(doc: Pick<BotDocument, "kind">): string {
  return doc.kind === "soul" ? BOT_HOME_TITLES.rules : BOT_HOME_TITLES.memory;
}

/**
 * Rules or Memory, one text to write in like a note (DeskBotMaterials `view=rules|memory`, decision 0225). It is saved
 * when the text is left, and a notice offers Undo, so there is no Save. Only a text that somebody else changed
 * meanwhile asks first.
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
  const title = botDocumentTitle(doc);
  // One notice for each text, however often it is left.
  const notice = { id: `bot-document:${bot.environmentId}:${bot.botId}:${doc.kind}` };

  function save() {
    const { text, saved } = draft;
    const before = doc.content;
    const undo = () =>
      void onSaveDocument(doc.kind, before).then(
        () => toast.success("Undone", notice),
        () => toast.error(`Could not undo it. Your change is still in ${title}.`, notice),
      );
    void onSaveDocument(doc.kind, text).then(
      () => {
        saved(text);
        toast.success(`${title} saved`, { ...notice, action: { label: "Undo", onClick: undo } });
      },
      () =>
        toast.error(`Could not save ${title}. Your text is still here.`, {
          ...notice,
          action: { label: "Try again", onClick: save },
        }),
    );
  }

  const leave = useEffectEvent(() => {
    if (draft.unsaved && !draft.outdated && !saving) save();
  });
  // A page that goes away does not blur its field.
  useEffect(() => () => leave(), []);

  return (
    <>
      <BotHomeCardBar to={BOT_HOME_TITLES.knowledge} onBack={onBack}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{title}</h2>
        <BotDocumentMenu title={title} saving={saving} onSaveDocument={onSaveDocument} />
      </BotHomeCardBar>
      <BotHomeCardBody className="pt-0.5 pr-2 pl-4">
        <p className="m-0 mb-2 text-body text-fg-muted">
          {doc.kind === "soul"
            ? `${botName} reads these before every task.`
            : `${botName} adds to this as it learns. You can change or remove anything.`}
        </p>
        {draft.outdated && (
          <div role="status" data-slot="bot-document-outdated" className="mb-3 text-body text-fg">
            <p className="m-0 mb-2">{title} changed while you were writing. Which text stays?</p>
            <span className="flex gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={save}
                className={BOT_SETTINGS_PILL_ACTION_CLASS}
              >
                Mine
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={draft.discard}
                className={BOT_SETTINGS_PILL_ACTION_CLASS}
              >
                The newer one
              </button>
            </span>
          </div>
        )}
        <Textarea
          data-slot="bot-document-editor"
          aria-label={title}
          value={draft.text}
          onChange={(event) => draft.write(event.target.value)}
          onBlur={() => {
            if (draft.unsaved && !draft.outdated && !saving) save();
          }}
          className="-mx-2 field-sizing-content min-h-64 w-auto flex-1 resize-none rounded-row border-0 bg-transparent px-2 py-1 text-body-lg leading-5.5 focus-visible:ring-2 focus-visible:ring-line-focus"
        />
      </BotHomeCardBody>
    </>
  );
}
