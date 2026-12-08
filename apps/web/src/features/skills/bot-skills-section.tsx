import {
  parseSkillMarkdown,
  type CascadeRevocationPreview,
  type SkillDetail,
  type SkillSummary,
} from "@sigo/skills/contract";
import { groupSkillsForDisplay } from "@sigo/skills/headless";
import {
  ArrowLeft,
  BookOpen,
  Download,
  GitFork,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Upload,
} from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  cn,
  toast,
} from "../../ui/index.ts";
import { useBotSkills, useSkillDetail } from "./skills-api.ts";

function SkillRow({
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
          : skill.sourceKind === "workspace"
            ? "Workspace"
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
        !first && "border-t border-line-hair",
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

function SkillInspector({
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
              : detail.sourceKind === "workspace"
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
        {detail.sourceKind !== "workspace" && (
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
                  className="rounded-tile bg-fill-regular px-2.5 py-1.5 font-mono text-caption text-fg-subtle"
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
              className="h-8 rounded-tile border-0 bg-fill-regular px-2.5 text-body-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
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
              className="h-8 rounded-tile border-0 bg-fill-regular px-2.5 text-body-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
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
          <div className="overflow-hidden rounded-card bg-fill-regular">
            {detail.versions.map((ver, idx) => (
              <div
                key={ver.id}
                className={cn(
                  "flex items-center justify-between gap-2 px-2.5 py-1.5 text-caption",
                  idx > 0 && "border-t border-line-hair",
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

/**
 * Modular Skills section inside Bot Home `Materials` tab:
 * lists Official, Custom, Untrusted, and Workspace skills; supports inspection, one-action fork,
 * SKILL.md import/export, user-authored catalog description approval, and cascade revocation.
 */
export function BotSkillsSection({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const {
    skills,
    catalog,
    saveSkill,
    forkOfficial,
    toggleSkill,
    importSkill,
    exportSkill,
    previewRevocation,
    executeRevocation,
  } = useBotSkills(environmentId, botId);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importSlug, setImportSlug] = useState("");
  const [importMarkdown, setImportMarkdown] = useState("");
  const [importSource, setImportSource] = useState("manual");
  const [revocationPreview, setRevocationPreview] = useState<CascadeRevocationPreview | null>(null);

  const detailQuery = useSkillDetail(environmentId, botId, selectedSlug);
  const activeDetail = detailQuery.data?.skill;
  const grouped = groupSkillsForDisplay(skills);

  const busy =
    saveSkill.isPending ||
    forkOfficial.isPending ||
    toggleSkill.isPending ||
    importSkill.isPending ||
    exportSkill.isPending ||
    previewRevocation.isPending ||
    executeRevocation.isPending;

  function handleFork(officialSlug: string) {
    forkOfficial.mutate(
      { officialSlug },
      {
        onSuccess(res) {
          toast.success(`Forked /${res.skill.slug}`);
          setSelectedSlug(res.skill.slug);
        },
        onError() {
          toast.error("Could not fork Official skill.");
        },
      },
    );
  }

  function handleSave(
    detail: SkillDetail,
    input: { readonly name: string; readonly description: string; readonly body: string },
  ) {
    saveSkill.mutate(
      {
        slug: detail.slug,
        name: input.name,
        description: input.description,
        body: input.body,
        references: detail.references,
        userAuthoredDescription: true,
      },
      {
        onSuccess(res) {
          toast.success(`Saved /${res.skill.slug} v${res.version.versionNumber}`);
        },
        onError() {
          toast.error("Could not save skill.");
        },
      },
    );
  }

  function handleToggle(detail: SkillDetail, enabled: boolean) {
    toggleSkill.mutate(
      {
        skillRef: detail.sourceKind === "official" ? detail.id : detail.slug,
        enabled,
      },
      {
        onSuccess() {
          toast.success(enabled ? `Enabled /${detail.slug}` : `Disabled /${detail.slug}`);
        },
        onError() {
          toast.error("Could not update skill state.");
        },
      },
    );
  }

  function handleExport(detail: SkillDetail) {
    exportSkill.mutate(
      { slugOrId: detail.slug },
      {
        onSuccess(res) {
          try {
            const blob = new Blob([res.bundle.skillMarkdown], { type: "text/markdown" });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `${res.bundle.slug}-SKILL.md`;
            anchor.click();
            URL.revokeObjectURL(url);
          } catch {
            // Non-browser test environments may omit Blob URL download support.
          }
          toast.success(`Exported /${res.bundle.slug}`);
        },
        onError() {
          toast.error("Could not export skill.");
        },
      },
    );
  }

  function handleImportSubmit() {
    const markdown = importMarkdown.trim();
    if (!markdown) return;
    importSkill.mutate(
      {
        ...(importSlug.trim() && { slug: importSlug.trim().toLowerCase() }),
        skillMarkdown: markdown,
        sourceLabel: importSource.trim() || "manual",
      },
      {
        onSuccess(res) {
          toast.success(`Imported untrusted skill /${res.skill.slug}`);
          setImportOpen(false);
          setImportSlug("");
          setImportMarkdown("");
          setSelectedSlug(res.skill.slug);
        },
        onError() {
          toast.error("Could not import SKILL.md. Check slug and markdown format.");
        },
      },
    );
  }

  function handlePreviewRevocation(detail: SkillDetail) {
    previewRevocation.mutate(
      { skillId: detail.id },
      {
        onSuccess(res) {
          setRevocationPreview(res.preview);
        },
        onError() {
          toast.error("Could not compute cascade revocation preview.");
        },
      },
    );
  }

  function handleConfirmRevocation() {
    if (!revocationPreview) return;
    const rootSkillId = revocationPreview.rootSkillId;
    executeRevocation.mutate(
      {
        skillId: rootSkillId,
        reason: "User-initiated cascade revocation from Bot home",
      },
      {
        onSuccess(res) {
          setRevocationPreview(null);
          setSelectedSlug(null);
          toast.success(
            `Revoked ${res.result.affectedSkills.length} affected ${res.result.affectedSkills.length === 1 ? "skill" : "skills"}`,
          );
        },
        onError() {
          toast.error("Cascade revocation failed.");
        },
      },
    );
  }

  if (selectedSlug && activeDetail) {
    return (
      <>
        <SkillInspector
          key={`${activeDetail.id}:${activeDetail.activeVersionNumber}`}
          detail={activeDetail}
          busy={busy}
          onBack={() => setSelectedSlug(null)}
          onFork={() => handleFork(activeDetail.slug)}
          onSave={(input) => handleSave(activeDetail, input)}
          onToggle={(enabled) => handleToggle(activeDetail, enabled)}
          onExport={() => handleExport(activeDetail)}
          onRequestRevocation={() => handlePreviewRevocation(activeDetail)}
        />
        <AlertDialog
          open={revocationPreview !== null}
          onOpenChange={(open) => {
            if (!open) setRevocationPreview(null);
          }}
        >
          <AlertDialogContent data-slot="cascade-revocation-dialog">
            <AlertDialogHeader>
              <AlertDialogTitle>Cascade revoke /{revocationPreview?.rootSlug}?</AlertDialogTitle>
              <AlertDialogDescription>
                This reverts or disables all affected descendant skills in a single transaction:
              </AlertDialogDescription>
            </AlertDialogHeader>
            {revocationPreview && (
              <div className="flex flex-col gap-1.5 rounded-card bg-fill-regular p-2.5 text-caption">
                {revocationPreview.affectedSkills.map((item) => (
                  <div
                    key={item.skillId}
                    data-slot="revocation-affected-row"
                    data-skill-slug={item.slug}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="font-mono text-fg">/{item.slug}</span>
                    <span className="text-fg-muted">
                      {item.action === "revert"
                        ? `Revert to v${item.revertToVersionNumber}`
                        : "Disable & remove"}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={executeRevocation.isPending}
                data-slot="confirm-cascade-revoke-button"
                onClick={handleConfirmRevocation}
              >
                Revoke affected skills
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  return (
    <section data-slot="bot-skills-section" aria-label="Skills" className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <h3 className="m-0 flex items-center gap-1.5 text-body font-bold text-fg">
          <BookOpen aria-hidden="true" className="size-3.5 text-fg-subtle" />
          <span>Skills</span>
          {catalog && (
            <span className="font-normal text-fg-subtle">{catalog.entries.length} in catalog</span>
          )}
        </h3>
        <button
          type="button"
          data-slot="open-import-skill-button"
          onClick={() => setImportOpen((open) => !open)}
          className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-fill-regular px-2.5 text-caption font-medium text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Upload aria-hidden="true" className="size-3" />
          <span>Import</span>
        </button>
      </div>

      {importOpen && (
        <div
          data-slot="import-skill-form"
          className="flex flex-col gap-2 rounded-card bg-fill-regular p-3"
        >
          <span className="text-caption font-semibold text-fg">Import SKILL.md (untrusted)</span>
          <input
            type="text"
            aria-label="Skill slug"
            placeholder="slug (e.g. team-lint)"
            value={importSlug}
            onChange={(event) => setImportSlug(event.target.value)}
            className="h-8 rounded-tile border-0 bg-surface-card px-2.5 font-mono text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <input
            type="text"
            aria-label="Source label"
            placeholder="Source label (e.g. github-gist)"
            value={importSource}
            onChange={(event) => setImportSource(event.target.value)}
            className="h-8 rounded-tile border-0 bg-surface-card px-2.5 text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <textarea
            aria-label="SKILL.md contents"
            placeholder="Paste SKILL.md contents..."
            value={importMarkdown}
            onChange={(event) => setImportMarkdown(event.target.value)}
            className="min-h-24 resize-y rounded-tile border-0 bg-surface-card p-2 font-mono text-caption text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => setImportOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="small"
              variant="primary"
              disabled={importSkill.isPending || !importMarkdown.trim()}
              data-slot="submit-import-skill-button"
              onClick={handleImportSubmit}
            >
              Import skill
            </Button>
          </div>
        </div>
      )}

      {(
        [
          { id: "official", label: "Official skills", items: grouped.official },
          { id: "custom", label: "Custom skills", items: grouped.custom },
          { id: "untrusted", label: "Untrusted skills", items: grouped.untrusted },
          { id: "workspace", label: "Workspace skills", items: grouped.workspace },
        ] as const
      )
        .filter((group) => group.items.length > 0)
        .map((group) => (
          <div key={group.id} className="flex flex-col gap-1">
            <span className="px-1 text-caption font-medium text-fg-subtle">{group.label}</span>
            <div className="overflow-hidden rounded-card bg-fill-regular">
              {group.items.map((skill, index) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  first={index === 0}
                  onInspect={(slug) => setSelectedSlug(slug)}
                />
              ))}
            </div>
          </div>
        ))}
    </section>
  );
}
