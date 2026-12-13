import type { CascadeRevocationPreview, SkillDetail } from "@sigo/skills/contract";
import { groupSkillsForDisplay } from "@sigo/skills/headless";
import { BookOpen, Upload } from "lucide-react";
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
  toast,
} from "../../ui/index.ts";
import { SkillInspector, SkillRow } from "./bot-skill-rows.tsx";
import { SkillImportForm } from "./skill-import-form.tsx";
import { useBotSkills, useSkillDetail } from "./skills-api.ts";

/**
 * Modular Skills section inside Bot Home `Materials` tab:
 * lists Official, Custom, Untrusted, and Checkout skills; supports inspection, one-action fork,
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
        <SkillImportForm
          importSlug={importSlug}
          importMarkdown={importMarkdown}
          importSource={importSource}
          importPending={importSkill.isPending}
          onSlugChange={setImportSlug}
          onMarkdownChange={setImportMarkdown}
          onSourceChange={setImportSource}
          onCancel={() => setImportOpen(false)}
          onSubmit={handleImportSubmit}
        />
      )}

      {(
        [
          { id: "official", label: "Official skills", items: grouped.official },
          { id: "custom", label: "Custom skills", items: grouped.custom },
          { id: "untrusted", label: "Untrusted skills", items: grouped.untrusted },
          { id: "checkout", label: "Checkout skills", items: grouped.checkout },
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
