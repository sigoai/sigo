import {
  isOfficialSkillSlug,
  normalizeSkillSlug,
  parseSkillMarkdown,
  SKILL_SLUG_PATTERN,
} from "@sigo/skills/contract";
import { ShieldAlert } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent } from "react";

import { Button, Input, Textarea, toast } from "../../ui/index.ts";
import {
  BOT_HOME_BAR_ACTION_CLASS,
  BOT_HOME_BAR_TITLE_CLASS,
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

/**
 * The command an import creates and what blocks it (decision 0142): the Name comes from the front
 * matter until you type one; errors sit on Name (no name, invalid, an Official skill's name, or a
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
        ? "This SKILL.md has no name. Enter one to import it."
        : undefined
      : !SKILL_SLUG_PATTERN.test(slug)
        ? "Use lowercase letters, numbers and hyphens."
        : isOfficialSkillSlug(slug)
          ? `An Official skill is named /${slug}. Choose another name.`
          : existingSlugs.includes(slug)
            ? `You already have /${slug}. Choose another name.`
            : undefined;
  return { slug, error, ready: hasMarkdown && slug !== "" && error === undefined };
}

/**
 * Import skill, a sub-view of Bot home's card (DeskBotMaterials `view=import|importError`): the card
 * bar holds Back and Import (disabled until SKILL.md has text and Name is valid); then a notice that
 * imported skills start untrusted, and the SKILL.md, Name and Source fields.
 */
export function SkillImportForm({
  draft,
  existingSlugs,
  botName,
  pending,
  onMarkdownChange,
  onNameChange,
  onSourceChange,
  onSubmit,
  onBack,
}: {
  readonly draft: SkillImportDraft;
  readonly existingSlugs: readonly string[];
  readonly botName: string;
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

  return (
    <div data-slot="import-skill-form" className="flex min-h-0 flex-1 flex-col">
      <BotHomeCardBar
        backLabel="Back to Materials"
        onBack={onBack}
        dirty={dirty}
        discardSubject="this import"
      >
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>Import skill</h2>
        <Button
          type="button"
          size="small"
          variant="primary"
          disabled={!ready || pending}
          data-slot="submit-import-skill-button"
          onClick={() => onSubmit(slug)}
          className={BOT_HOME_BAR_ACTION_CLASS}
        >
          {pending ? "Importing…" : "Import"}
        </Button>
      </BotHomeCardBar>

      <BotHomeCardBody className="gap-4 pt-0">
        <p role="note" className="m-0 flex items-start gap-2 px-1 pt-0.5 text-label text-fg-muted">
          <ShieldAlert
            aria-hidden="true"
            className="mt-px size-3.5 flex-none text-status-attention"
          />
          <span>
            Imported skills start untrusted. {botName} won&apos;t list one until you review it and
            write its description.
          </span>
        </p>
        <SkillFormField
          label="SKILL.md"
          htmlFor={`${ids}-markdown`}
          helper="Its front matter fills in the name below."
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
            className={`${skillTextareaClass(true)} min-h-32`}
          />
        </SkillFormField>
        <SkillFormField
          label="Name"
          htmlFor={`${ids}-name`}
          helper={`Type /${slug || "skill-name"} in the conversation to use it.`}
          error={error}
        >
          <Input
            id={`${ids}-name`}
            size="sm"
            destructive={error !== undefined}
            aria-invalid={error !== undefined}
            aria-describedby={fieldMessageId(`${ids}-name`)}
            leftIcon={<span className="text-fg-subtle">/</span>}
            placeholder="skill-name"
            value={slug}
            onChange={(event) =>
              onNameChange(event.target.value.toLowerCase().replaceAll(/[^a-z0-9-]+/g, "-"))
            }
            className={`${skillInputClass(error !== undefined)} gap-px font-mono text-body-sm`}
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
      </BotHomeCardBody>
    </div>
  );
}

/** Import skill sub-view wired to the skills API; the new skill's detail opens after importing. */
export function SkillImportView({
  environmentId,
  botId,
  botName,
  onBack,
  onImported,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly onBack: () => void;
  readonly onImported: (slug: string) => void;
}) {
  const { skills, importSkill } = useBotSkills(environmentId, botId);
  const [markdown, setMarkdown] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [source, setSource] = useState("");

  function handleSubmit(slug: string) {
    importSkill.mutate(
      {
        slug,
        skillMarkdown: markdown.trim(),
        ...(source.trim() && { sourceLabel: source.trim() }),
      },
      {
        onSuccess(res) {
          toast.success(`Imported /${res.skill.slug}`);
          onImported(res.skill.slug);
        },
        onError() {
          toast.error("Could not import this SKILL.md.");
        },
      },
    );
  }

  return (
    <SkillImportForm
      draft={{ markdown, name, source }}
      existingSlugs={skills.map((skill) => skill.slug)}
      botName={botName}
      pending={importSkill.isPending}
      onMarkdownChange={setMarkdown}
      onNameChange={setName}
      onSourceChange={setSource}
      onSubmit={handleSubmit}
      onBack={onBack}
    />
  );
}
