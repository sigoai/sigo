import { parseSkillMarkdown, type SkillDetail, type SkillSummary } from "@sigo/skills/contract";
import { ArrowLeft, Download, GitFork, RotateCcw, ShieldAlert, Sparkles } from "lucide-react";
import { useState } from "react";

import { Button, cn, INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS } from "../../ui/index.ts";

export function SkillRow({
  skill,
  first,
  onInspect,
}: {
  readonly skill: SkillSummary;
  readonly first: boolean;
  readonly onInspect: (slug: string) => void;
}) {
  const statusTag = !skill.enabledForBot
    ? "Off"
    : skill.tainted && !skill.userAuthoredDescription
      ? "Needs description"
      : skill.tainted
        ? "Untrusted"
        : skill.sourceKind === "official"
          ? "Official"
          : skill.sourceKind === "checkout"
            ? "Checkout"
            : undefined;

  return (
    <button
      type="button"
      data-slot="bot-skill-row"
      data-skill-slug={skill.slug}
      data-skill-source={skill.sourceKind}
      data-skill-tainted={skill.tainted ? "true" : "false"}
      onClick={() => onInspect(skill.slug)}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 py-2.5 text-left text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
        !first && INSET_GROUP_DIVIDER_CLASS,
      )}
    >
      <span className="grid size-7 flex-none place-items-center rounded-tile bg-surface-card text-fg-muted">
        {skill.tainted ? (
          <ShieldAlert aria-hidden="true" className="size-3.5 text-status-attention" />
        ) : (
          <Sparkles aria-hidden="true" className="size-3.5" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-mono text-label font-medium text-fg">/{skill.slug}</span>
          {statusTag && (
            <span
              className={cn(
                "ml-auto flex-none text-caption",
                skill.tainted ? "font-medium text-status-attention" : "text-fg-subtle",
              )}
            >
              {statusTag}
            </span>
          )}
        </span>
        <span className="truncate text-caption text-fg-subtle">{skill.description}</span>
      </span>
    </button>
  );
}

export function SkillInspector({
  detail,
  busy,
  onBack,
  onFork,
  onSave,
  onToggle,
  onExport,
  onRequestRevocation,
}: {
  readonly detail: SkillDetail;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onFork: () => void;
  readonly onSave: (input: {
    readonly name: string;
    readonly description: string;
    readonly body: string;
  }) => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onExport: () => void;
  readonly onRequestRevocation: () => void;
}) {
  const parsedBody = parseSkillMarkdown(detail.skillMarkdown).body;
  const [nameDraft, setNameDraft] = useState(detail.name);
  const [descDraft, setDescDraft] = useState(detail.description);
  const [bodyDraft, setBodyDraft] = useState(parsedBody);

  const isDirty =
    nameDraft.trim() !== detail.name ||
    descDraft.trim() !== detail.description ||
    bodyDraft !== parsedBody ||
    (detail.tainted && !detail.userAuthoredDescription);

  return (
    <section
      data-slot="skill-inspector"
      data-skill-slug={detail.slug}
      aria-label={`Inspect skill ${detail.slug}`}
      className="flex flex-col gap-3"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Back to Skills"
          onClick={onBack}
          className="grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-mono text-body font-semibold text-fg">/{detail.slug}</span>
          <span className="truncate text-caption text-fg-subtle">
            {detail.sourceKind === "official"
              ? `Official skill v${detail.officialVersion ?? "1.0.0"}`
              : detail.sourceKind === "checkout"
                ? "Repository skill (view-only)"
                : detail.tainted
                  ? `Untrusted · v${detail.activeVersionNumber} (${detail.taintSource ?? "tainted"})`
                  : `Custom skill · v${detail.activeVersionNumber}`}
          </span>
        </div>
      </div>

      {detail.tainted && (
        <div
          data-slot="skill-taint-banner"
          className="flex items-start gap-2 rounded-card bg-fill-regular px-3 py-2 text-caption text-fg-muted ring-1 ring-status-attention/40"
        >
          <ShieldAlert
            aria-hidden="true"
            className="mt-0.5 size-3.5 flex-none text-status-attention"
          />
          <span>
            {detail.userAuthoredDescription
              ? "Untrusted lineage persists across edits. Reading this skill taints the active turn."
              : "Excluded from Skill catalog until you review and save a user-authored description."}
          </span>
        </div>
      )}

      {/* Action toolbar */}
      <div className="flex flex-wrap items-center gap-1.5">
        {detail.sourceKind === "official" && (
          <Button
            type="button"
            size="small"
            variant="primary"
            disabled={busy}
            data-slot="fork-official-skill-button"
            onClick={onFork}
          >
            <GitFork aria-hidden="true" className="size-3.5" />
            <span>Fork skill</span>
          </Button>
        )}
        {detail.sourceKind !== "checkout" && (
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={busy}
            data-slot="toggle-skill-button"
            onClick={() => onToggle(!detail.enabledForBot)}
          >
            {detail.enabledForBot ? "Disable" : "Enable"}
          </Button>
        )}
        <Button
          type="button"
          size="small"
          variant="secondary"
          disabled={busy}
          data-slot="export-skill-button"
          onClick={onExport}
        >
          <Download aria-hidden="true" className="size-3.5" />
          <span>Export</span>
        </Button>
        {!detail.readOnly && detail.tainted && (
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={busy}
            data-slot="cascade-revoke-button"
            onClick={onRequestRevocation}
          >
            <RotateCcw aria-hidden="true" className="size-3.5" />
            <span>Cascade revoke</span>
          </Button>
        )}
      </div>

      {detail.readOnly ? (
        <div className="flex flex-col gap-2">
          <pre
            data-slot="skill-readonly-preview"
            className="m-0 max-h-60 overflow-auto rounded-card bg-fill-regular p-3 font-mono text-caption whitespace-pre-wrap text-fg"
          >
            {detail.skillMarkdown}
          </pre>
          {detail.references.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-caption font-semibold text-fg-muted">Reference files</span>
              {detail.references.map((ref) => (
                <div
                  key={ref.path}
                  className="rounded-inner bg-fill-regular px-2.5 py-1.5 font-mono text-caption text-fg-subtle"
                >
                  {ref.path}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-caption font-medium text-fg-muted">Name</span>
            <input
              type="text"
              data-slot="skill-name-input"
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              className="h-8 rounded-inner border-0 bg-fill-regular px-2.5 text-body-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-caption font-medium text-fg-muted">
              Catalog description
              {detail.tainted && !detail.userAuthoredDescription && " (required to enter catalog)"}
            </span>
            <input
              type="text"
              data-slot="skill-description-input"
              value={descDraft}
              onChange={(event) => setDescDraft(event.target.value)}
              className="h-8 rounded-inner border-0 bg-fill-regular px-2.5 text-body-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-caption font-medium text-fg-muted">SKILL.md body</span>
            <textarea
              data-slot="skill-body-editor"
              value={bodyDraft}
              onChange={(event) => setBodyDraft(event.target.value)}
              className="min-h-40 resize-y rounded-card border-0 bg-fill-regular p-2.5 font-mono text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
            />
          </label>
          <Button
            type="button"
            size="small"
            variant="primary"
            disabled={busy || !isDirty || !nameDraft.trim() || !descDraft.trim()}
            data-slot="save-skill-button"
            onClick={() =>
              onSave({
                name: nameDraft.trim(),
                description: descDraft.trim(),
                body: bodyDraft,
              })
            }
          >
            {detail.tainted && !detail.userAuthoredDescription
              ? "Save & add to Skill catalog"
              : "Save skill"}
          </Button>
        </div>
      )}

      {detail.versions.length > 0 && (
        <div data-slot="skill-version-history" className="flex flex-col gap-1">
          <span className="text-caption font-semibold text-fg-muted">
            Version provenance ({detail.versions.length})
          </span>
          <div className={INSET_GROUP_CLASS}>
            {detail.versions.map((ver, idx) => (
              <div
                key={ver.id}
                className={cn(
                  "flex items-center justify-between gap-2 px-3 py-1.5 text-caption",
                  idx > 0 && INSET_GROUP_DIVIDER_CLASS,
                )}
              >
                <span className="font-mono text-fg">v{ver.versionNumber}</span>
                <span className="min-w-0 flex-1 truncate text-fg-subtle">
                  {ver.createdBy}
                  {ver.tainted ? " · untrusted" : " · trusted"}
                  {ver.revokedAt ? " · revoked" : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
