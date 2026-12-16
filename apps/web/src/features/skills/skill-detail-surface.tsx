import {
  parseSkillMarkdown,
  type SkillDetail,
  type SkillVersionRecord,
} from "@sigo/skills/contract";
import { Ellipsis, ShieldAlert } from "lucide-react";
import { useId, useState } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Textarea,
} from "../../ui/index.ts";
import {
  BOT_HOME_BAR_ACTION_CLASS,
  BOT_HOME_BAR_TITLE_CLASS,
  BotHomeCardBar,
  BotHomeCardBody,
} from "../bots/bot-home-card.tsx";
import { skillNeedsReview } from "./bot-skill-rows.tsx";
import {
  SkillReferenceFiles,
  skillImportSource,
  skillMetaLine,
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

/**
 * Skill detail, a sub-view of Bot home's card (DeskBotMaterials `view=skill|skillOfficial|
 * skillUntrusted`): the card bar holds Back, `/slug`, the primary action and `⋯`; then the source
 * and version line, the untrusted banner, the form (Name, Description, Instructions), Reference
 * files and Versions. Official and Repository skills are read-only; Official leads with Fork to
 * edit. An untrusted skill's Description starts empty: the file's own description never reaches
 * the Skill catalog until you write one.
 */
export function SkillDetailSurface({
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
  const [name, setName] = useState(detail.name);
  const [description, setDescription] = useState(needsReview ? "" : detail.description);
  const [bodyDraft, setBodyDraft] = useState(body);

  const dirty =
    !detail.readOnly &&
    (name !== detail.name ||
      description !== (needsReview ? "" : detail.description) ||
      bodyDraft !== body);
  const canSave = dirty && !busy && name.trim() !== "" && description.trim() !== "";
  const slugTitle = `/${detail.slug}`;
  const source = skillImportSource(detail.taintSource);

  return (
    <div
      data-slot="skill-inspector"
      data-skill-slug={detail.slug}
      className="flex min-h-0 flex-1 flex-col"
    >
      <BotHomeCardBar
        backLabel="Back to Materials"
        onBack={onBack}
        dirty={dirty}
        discardSubject={slugTitle}
      >
        <h2 className={cn(BOT_HOME_BAR_TITLE_CLASS, "font-mono font-medium")}>
          <span className="truncate">{slugTitle}</span>
        </h2>
        {official ? (
          <Button
            type="button"
            size="small"
            variant="primary"
            disabled={busy}
            data-slot="fork-official-skill-button"
            onClick={onFork}
            className={BOT_HOME_BAR_ACTION_CLASS}
          >
            Fork to edit
          </Button>
        ) : (
          !detail.readOnly && (
            <Button
              type="button"
              size="small"
              variant="primary"
              disabled={!canSave}
              data-slot="save-skill-button"
              onClick={() =>
                onSave({ name: name.trim(), description: description.trim(), body: bodyDraft })
              }
              className={BOT_HOME_BAR_ACTION_CLASS}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          )
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`More actions for ${slugTitle}`}
              className="right-rail-icon-btn"
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem data-slot="export-skill-button" disabled={busy} onSelect={onExport}>
              Export SKILL.md
            </DropdownMenuItem>
            {official && (
              <DropdownMenuItem disabled={busy} onSelect={onFork}>
                Fork to edit
              </DropdownMenuItem>
            )}
            {detail.tainted && !detail.readOnly && (
              <DropdownMenuItem
                data-slot="cascade-revoke-button"
                variant="destructive"
                disabled={busy}
                onSelect={onRequestRevoke}
              >
                Revoke…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </BotHomeCardBar>

      <BotHomeCardBody className="gap-4 pt-0">
        <div className="flex flex-col px-1 pt-0.5 text-label text-fg-subtle">
          <span>{skillMetaLine(detail, botName, now)}</span>
          {official && <span>Updates with Sigo. Fork to edit your own copy.</span>}
        </div>

        {needsReview && (
          <div
            role="note"
            data-slot="skill-taint-banner"
            className="flex items-start gap-2 rounded-card bg-status-attention-dim px-3 py-2.5 text-label text-fg"
          >
            <ShieldAlert
              aria-hidden="true"
              className="mt-px size-3.5 flex-none text-status-attention"
            />
            <span>
              {source !== undefined && (
                <>
                  Imported from <span className="font-medium">{source}</span>.{" "}
                </>
              )}
              {botName} won&apos;t list it until you write its description.
            </span>
          </div>
        )}

        {detail.readOnly ? (
          <>
            <SkillFormField label="Name">
              <span className="px-1 text-body text-fg">{detail.name}</span>
            </SkillFormField>
            <SkillFormField label="Description">
              <span className="px-1 text-body text-fg">{detail.description}</span>
            </SkillFormField>
            <SkillFormField label="Instructions">
              <pre
                data-slot="skill-readonly-preview"
                className="m-0 rounded-card bg-fill-faint px-3 py-2.25 font-mono text-body-sm wrap-anywhere whitespace-pre-wrap text-fg"
              >
                {body}
              </pre>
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
                onChange={(event) => setName(event.target.value)}
                className={skillInputClass()}
              />
            </SkillFormField>
            <SkillFormField
              label="Description"
              htmlFor={`${ids}-description`}
              helper={`${needsReview ? "Write it in your own words." : "Shown in the / menu."} ${botName} reads it to decide when to run this skill.`}
            >
              <Textarea
                id={`${ids}-description`}
                data-slot="skill-description-input"
                aria-describedby={fieldMessageId(`${ids}-description`)}
                placeholder="What it does and when to use it"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                className={skillTextareaClass()}
              />
            </SkillFormField>
            <SkillFormField
              label="Instructions"
              htmlFor={`${ids}-body`}
              helper="SKILL.md body, loaded only when the skill runs."
            >
              <Textarea
                id={`${ids}-body`}
                data-slot="skill-body-editor"
                aria-describedby={fieldMessageId(`${ids}-body`)}
                value={bodyDraft}
                onChange={(event) => setBodyDraft(event.target.value)}
                className={skillTextareaClass(true)}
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
      </BotHomeCardBody>
    </div>
  );
}
