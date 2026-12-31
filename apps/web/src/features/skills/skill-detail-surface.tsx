import {
  parseSkillMarkdown,
  type SkillDetail,
  type SkillVersionRecord,
} from "@sigo/skills/contract";
import { skillNeedsReview } from "@sigo/skills/headless";
import { Ellipsis } from "lucide-react";
import { useId } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Textarea,
} from "../../ui/index.ts";
import {
  createBotDrafts,
  useStoredBotDraft,
  writeBotDraft,
  type BotReference,
} from "../bots/bot-drafts.ts";
import {
  BOT_HOME_BAR_TITLE_CLASS,
  BotHomeCardBar,
  BotHomeCardBody,
  BotHomeUnsavedMarker,
  BOT_HOME_FORM_ACTIONS_CLASS,
} from "../bots/bot-home-card.tsx";
import {
  SkillReferenceFiles,
  skillImportSource,
  skillOrigin,
  SkillVersions,
} from "./skill-detail-sections.tsx";
import {
  fieldMessageId,
  SkillFormField,
  skillInputClass,
  skillTextareaClass,
} from "./skill-form-field.tsx";

export interface SkillDraft {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

/** What was written on a skill and not saved, and the version it was written on. */
const drafts = createBotDrafts<SkillDraft & { readonly version: number }>();

/**
 * One skill, a page over Materials (DeskBotMaterials `view=skill|skillOfficial|skillUntrusted`): what
 * it is for, its steps, its files and versions. Skills from Sigo and from a repository are only
 * read; one from Sigo can be copied. A skill added from a file is read before the Bot uses it: its
 * description starts empty, because the file's own words never reach the Bot until you write yours.
 */
export function SkillDetailSurface({
  bot,
  detail,
  botName,
  now,
  saving,
  busy,
  onBack,
  onSave,
  onFork,
  onExport,
  onRequestRevoke,
  onRestore,
}: {
  readonly bot: BotReference;
  readonly detail: SkillDetail;
  readonly botName: string;
  readonly now: number;
  readonly saving: boolean;
  /** Any skill action is running: every action stays disabled. */
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onSave: (draft: SkillDraft) => void;
  readonly onFork: () => void;
  readonly onExport: () => void;
  readonly onRequestRevoke: () => void;
  readonly onRestore: (version: SkillVersionRecord) => void;
}) {
  const ids = useId();
  const needsReview = skillNeedsReview(detail);
  const official = detail.sourceKind === "official";
  const body = parseSkillMarkdown(detail.skillMarkdown).body;
  const version = detail.activeVersionNumber;
  const stored = useStoredBotDraft(drafts, bot, detail.id);
  // A newer version, such as the one that saving makes, starts again from its own words.
  const draft: SkillDraft =
    stored?.version === version
      ? stored
      : { name: detail.name, description: needsReview ? "" : detail.description, body };
  const { name, description, body: bodyDraft } = draft;
  const change = (part: Partial<SkillDraft>) =>
    writeBotDraft(drafts, bot, detail.id, { ...draft, ...part, version });
  const leave = () => {
    writeBotDraft(drafts, bot, detail.id, undefined);
    onBack();
  };

  const dirty =
    !detail.readOnly &&
    (name !== detail.name ||
      description !== (needsReview ? "" : detail.description) ||
      bodyDraft !== body);
  const canSave = dirty && !busy && name.trim() !== "" && description.trim() !== "";
  const source = skillImportSource(detail.taintSource);
  const origin = needsReview ? undefined : skillOrigin(detail);
  const save = () =>
    onSave({ name: name.trim(), description: description.trim(), body: bodyDraft });

  return (
    <div
      data-slot="skill-inspector"
      data-skill-slug={detail.slug}
      className="flex min-h-0 flex-1 flex-col"
    >
      <BotHomeCardBar to="Skills" onBack={leave} discard={dirty ? detail.name : undefined}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS} title={`/${detail.slug}`}>
          <span className="truncate">{detail.name}</span>
          {dirty && (
            <>
              {" "}
              <BotHomeUnsavedMarker />
            </>
          )}
        </h2>
        {dirty && !needsReview && (
          <Button
            type="button"
            size="small"
            variant="primary"
            disabled={!canSave}
            data-slot="save-skill-button"
            onClick={save}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`More for ${detail.name}`}
              title={`More for ${detail.name}`}
              className="right-rail-icon-btn"
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem data-slot="export-skill-button" disabled={busy} onSelect={onExport}>
              Export SKILL.md
            </DropdownMenuItem>
            {detail.tainted && !detail.readOnly && !needsReview && (
              <DropdownMenuItem
                data-slot="cascade-revoke-button"
                variant="destructive"
                disabled={busy}
                onSelect={onRequestRevoke}
              >
                Remove…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </BotHomeCardBar>

      <BotHomeCardBody className="gap-4.5 pt-1 pr-2 pl-4">
        {origin !== undefined && <p className="m-0 text-body text-fg-subtle">{origin}</p>}
        {needsReview && (
          <div
            role="note"
            data-slot="skill-taint-banner"
            className="rounded-card bg-fill-faint px-3.5 py-3 text-body"
          >
            <p className="m-0 font-semibold text-fg">Read this before {botName} uses it</p>
            <p className="m-0 mt-0.5 text-fg-muted">
              You added it from {source ?? "a file"}. A skill can make {botName} run commands.
            </p>
          </div>
        )}

        {detail.readOnly ? (
          <>
            <SkillFormField label="What it does">
              <span className="text-body text-fg">{detail.description}</span>
            </SkillFormField>
            <SkillFormField label="Steps">
              <div
                data-slot="skill-readonly-preview"
                className="text-body wrap-anywhere whitespace-pre-wrap text-fg"
              >
                {body}
              </div>
            </SkillFormField>
          </>
        ) : (
          <>
            <SkillFormField label="Name" htmlFor={`${ids}-name`}>
              <Input
                id={`${ids}-name`}
                size="sm"
                data-slot="skill-name-input"
                value={name}
                onChange={(event) => change({ name: event.target.value })}
                className={skillInputClass()}
              />
            </SkillFormField>
            <SkillFormField
              label="What it does, and when to use it"
              htmlFor={`${ids}-description`}
              helper={
                needsReview
                  ? `Write it in your own words. ${botName} reads this to decide when to use it.`
                  : `${botName} reads this to decide when to use it.`
              }
            >
              <Textarea
                id={`${ids}-description`}
                data-slot="skill-description-input"
                aria-describedby={fieldMessageId(`${ids}-description`)}
                value={description}
                onChange={(event) => change({ description: event.target.value })}
                className={skillTextareaClass()}
              />
            </SkillFormField>
            <SkillFormField label="Steps" htmlFor={`${ids}-body`}>
              <Textarea
                id={`${ids}-body`}
                data-slot="skill-body-editor"
                value={bodyDraft}
                onChange={(event) => change({ body: event.target.value })}
                className={skillTextareaClass()}
              />
            </SkillFormField>
          </>
        )}

        {detail.references.length > 0 && <SkillReferenceFiles files={detail.references} />}
        {detail.versions.length > 0 && (
          <SkillVersions
            detail={detail}
            botName={botName}
            now={now}
            restoreDisabled={busy}
            onRestore={onRestore}
          />
        )}

        {official && (
          <div className={BOT_HOME_FORM_ACTIONS_CLASS}>
            <Button
              type="button"
              variant="primary"
              disabled={busy}
              data-slot="fork-official-skill-button"
              onClick={onFork}
            >
              Make my own copy
            </Button>
          </div>
        )}
        {needsReview && !detail.readOnly && (
          <div className={BOT_HOME_FORM_ACTIONS_CLASS}>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              data-slot="cascade-revoke-button"
              onClick={onRequestRevoke}
            >
              Remove
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!canSave}
              data-slot="save-skill-button"
              onClick={save}
            >
              {saving ? "Saving…" : `Let ${botName} use it`}
            </Button>
          </div>
        )}
      </BotHomeCardBody>
    </div>
  );
}
