import {
  isOfficialSkillSlug,
  normalizeSkillSlug,
  parseSkillMarkdown,
  SKILL_SLUG_PATTERN,
} from "@sigo/skills/contract";
import { useId, useRef, type ChangeEvent, type DragEvent } from "react";

import { Button, Input, Textarea, toast } from "../../ui/index.ts";
import { createBotDrafts, useStoredBotDraft, writeBotDraft } from "../bots/bot-drafts.ts";
import {
  BOT_HOME_BAR_TITLE_CLASS,
  BOT_HOME_FORM_ACTIONS_CLASS,
  BotHomeCardBar,
  BotHomeCardBody,
} from "../bots/bot-home-card.tsx";
import {
  fieldMessageId,
  SkillFormField,
  skillInputClass,
  skillTextareaClass,
} from "./skill-form-field.tsx";
import { useBotSkills } from "./skills-api.ts";

export interface SkillImportDraft {
  readonly markdown: string;
  /** The command name you typed; `null` until you type one, so the front matter fills it in. */
  readonly name: string | null;
  readonly source: string;
}

const EMPTY_IMPORT: SkillImportDraft = { markdown: "", name: null, source: "" };
/** The skill that is being added to a Bot. */
const drafts = createBotDrafts<SkillImportDraft>();

/**
 * The command an import creates and what blocks it (decision 0142): the Name comes from the front
 * matter until you type one; errors sit on Name (no name, invalid, an name of a skill from Sigo, or a
 * name you already have).
 */
export function resolveSkillImport(
  draft: SkillImportDraft,
  existingSlugs: readonly string[],
): { readonly slug: string; readonly error: string | undefined; readonly ready: boolean } {
  const frontName = parseSkillMarkdown(draft.markdown).name;
  const slug = draft.name ?? normalizeSkillSlug(frontName ?? "");
  const hasMarkdown = draft.markdown.trim() !== "";
  const error =
    slug === ""
      ? hasMarkdown && frontName === undefined
        ? "The file has no name. Write one here."
        : undefined
      : !SKILL_SLUG_PATTERN.test(slug)
        ? "Use lowercase letters, numbers and hyphens."
        : isOfficialSkillSlug(slug)
          ? `Sigo has a skill named /${slug}. Choose another name.`
          : existingSlugs.includes(slug)
            ? `You already have /${slug}. Choose another name.`
            : undefined;
  return { slug, error, ready: hasMarkdown && slug !== "" && error === undefined };
}

/**
 * Add a skill, a page over Materials (DeskBotMaterials `view=import|importError`): the file, the name
 * that calls it and where it came from. The Bot does not use it before you have read it.
 */
export function SkillImportForm({
  draft,
  existingSlugs,
  pending,
  onMarkdownChange,
  onNameChange,
  onSourceChange,
  onSubmit,
  onBack,
}: {
  readonly draft: SkillImportDraft;
  readonly existingSlugs: readonly string[];
  readonly pending: boolean;
  readonly onMarkdownChange: (markdown: string) => void;
  readonly onNameChange: (name: string) => void;
  readonly onSourceChange: (source: string) => void;
  readonly onSubmit: (slug: string) => void;
  readonly onBack: () => void;
}) {
  const ids = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { slug, error, ready } = resolveSkillImport(draft, existingSlugs);
  const dirty = draft.markdown.trim() !== "" || (draft.name ?? "") !== "" || draft.source !== "";

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) onMarkdownChange(await file.text());
  }

  async function handleDrop(event: DragEvent) {
    const file = event.dataTransfer.files[0];
    if (!file) return;
    event.preventDefault();
    onMarkdownChange(await file.text());
  }

  return (
    <div data-slot="import-skill-form" className="flex min-h-0 flex-1 flex-col">
      <BotHomeCardBar to="Skills" onBack={onBack} discard={dirty ? "this skill" : undefined}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>Add a skill</h2>
      </BotHomeCardBar>

      <BotHomeCardBody className="gap-4.5 pt-1 pr-2 pl-4">
        <SkillFormField
          label="Skill file"
          htmlFor={`${ids}-markdown`}
          helper="Paste it, or drop the file here."
          action={
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="-my-0.5 inline-flex h-5 flex-none cursor-pointer items-center rounded-inner border-0 bg-transparent px-1.5 text-label font-medium text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                Choose file…
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,text/markdown"
                tabIndex={-1}
                aria-label="Choose a SKILL.md file"
                onChange={(event) => void handleFile(event)}
                className="sr-only"
              />
            </>
          }
        >
          <Textarea
            id={`${ids}-markdown`}
            aria-describedby={fieldMessageId(`${ids}-markdown`)}
            value={draft.markdown}
            onChange={(event) => onMarkdownChange(event.target.value)}
            onDrop={(event) => void handleDrop(event)}
            className={`${skillTextareaClass()} min-h-32`}
          />
        </SkillFormField>
        <SkillFormField
          label="Name"
          htmlFor={`${ids}-name`}
          helper={slug ? `Type /${slug} in the conversation to use it.` : undefined}
          error={error}
        >
          <Input
            id={`${ids}-name`}
            size="sm"
            destructive={error !== undefined}
            aria-invalid={error !== undefined}
            aria-describedby={fieldMessageId(`${ids}-name`)}
            placeholder="For example team-lint"
            value={slug}
            onChange={(event) =>
              onNameChange(event.target.value.toLowerCase().replaceAll(/[^a-z0-9-]+/g, "-"))
            }
            className={skillInputClass(error !== undefined)}
          />
        </SkillFormField>
        <SkillFormField
          label="Source"
          optional
          htmlFor={`${ids}-source`}
          helper="Where it came from, shown on the skill."
        >
          <Input
            id={`${ids}-source`}
            size="sm"
            aria-describedby={fieldMessageId(`${ids}-source`)}
            placeholder="github.com/your-team/skills"
            value={draft.source}
            onChange={(event) => onSourceChange(event.target.value)}
            className={skillInputClass()}
          />
        </SkillFormField>
        <div className={BOT_HOME_FORM_ACTIONS_CLASS}>
          <Button type="button" variant="ghost" onClick={onBack}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!ready || pending}
            data-slot="submit-import-skill-button"
            onClick={() => onSubmit(slug)}
          >
            {pending ? "Adding…" : "Add"}
          </Button>
        </div>
      </BotHomeCardBody>
    </div>
  );
}

/** Add a skill, wired to the skills API; the new skill opens after it was added. */
export function SkillImportView({
  environmentId,
  botId,
  onBack,
  onImported,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly onBack: () => void;
  readonly onImported: (slug: string) => void;
}) {
  const { skills, importSkill } = useBotSkills(environmentId, botId);
  const bot = { environmentId, botId };
  const draft = useStoredBotDraft(drafts, bot, "import") ?? EMPTY_IMPORT;
  const store = (next: SkillImportDraft | undefined) => writeBotDraft(drafts, bot, "import", next);
  const change = (part: Partial<SkillImportDraft>) => store({ ...draft, ...part });

  function handleSubmit(slug: string) {
    void importSkill
      .mutateAsync(
        {
          slug,
          skillMarkdown: draft.markdown.trim(),
          ...(draft.source.trim() && { sourceLabel: draft.source.trim() }),
        },
        // Only while this page is still in front.
        { onSuccess: (res) => onImported(res.skill.slug) },
      )
      .then(
        (res) => {
          store(undefined);
          toast.success(`Added /${res.skill.slug}`);
        },
        () => toast.error("Could not add this skill. Check the file and try again."),
      );
  }

  return (
    <SkillImportForm
      draft={draft}
      existingSlugs={skills.map((skill) => skill.slug)}
      pending={importSkill.isPending}
      onMarkdownChange={(markdown) => change({ markdown })}
      onNameChange={(name) => change({ name })}
      onSourceChange={(source) => change({ source })}
      onSubmit={handleSubmit}
      onBack={() => {
        store(undefined);
        onBack();
      }}
    />
  );
}
