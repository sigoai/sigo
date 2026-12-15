import { Button, cn, INSET_GROUP_CLASS } from "../../ui/index.ts";

export function SkillImportForm({
  importSlug,
  importMarkdown,
  importSource,
  importPending,
  onSlugChange,
  onMarkdownChange,
  onSourceChange,
  onCancel,
  onSubmit,
}: {
  readonly importSlug: string;
  readonly importMarkdown: string;
  readonly importSource: string;
  readonly importPending: boolean;
  readonly onSlugChange: (value: string) => void;
  readonly onMarkdownChange: (value: string) => void;
  readonly onSourceChange: (value: string) => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}) {
  return (
    <div data-slot="import-skill-form" className={cn(INSET_GROUP_CLASS, "flex flex-col gap-2 p-3")}>
      <span className="text-caption font-semibold text-fg">Import SKILL.md (untrusted)</span>
      <input
        type="text"
        aria-label="Skill slug"
        placeholder="slug (e.g. team-lint)"
        value={importSlug}
        onChange={(event) => onSlugChange(event.target.value)}
        className="h-8 rounded-inner border-0 bg-surface-card px-2.5 font-mono text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      />
      <input
        type="text"
        aria-label="Source label"
        placeholder="Source label (e.g. github-gist)"
        value={importSource}
        onChange={(event) => onSourceChange(event.target.value)}
        className="h-8 rounded-inner border-0 bg-surface-card px-2.5 text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      />
      <textarea
        aria-label="SKILL.md contents"
        placeholder="Paste SKILL.md contents..."
        value={importMarkdown}
        onChange={(event) => onMarkdownChange(event.target.value)}
        className="min-h-24 resize-y rounded-inner border-0 bg-surface-card p-2 font-mono text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      />
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="small" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          size="small"
          variant="primary"
          disabled={importPending || !importMarkdown.trim()}
          data-slot="submit-import-skill-button"
          onClick={onSubmit}
        >
          Import skill
        </Button>
      </div>
    </div>
  );
}
