import {
  parseSkillMarkdown,
  type CascadeRevocationPreview,
  type SkillVersionRecord,
} from "@sigo/skills/contract";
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
  cn,
  toast,
} from "../../ui/index.ts";
import {
  BOT_HOME_BAR_TITLE_CLASS,
  BotHomeCardBar,
  BotHomeCardBody,
} from "../bots/bot-home-card.tsx";
import { BOT_SETTINGS_TEXT_ACTION_CLASS } from "../bots/bot-settings-section.tsx";
import { useNow } from "../workbench/use-now.ts";
import { SkillDetailSurface, type SkillDraft } from "./skill-detail-surface.tsx";
import { useBotSkills, useSkillDetail } from "./skills-api.ts";

function downloadSkillMarkdown(slug: string, markdown: string) {
  try {
    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slug}-SKILL.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch {
    // Non-browser test environments may omit Blob URL download support.
  }
}

/** "Revoke /slug?" (decision 0142): names what happens to forks, lists the affected skills, and is destructive. */
function SkillRevokeDialog({
  preview,
  botName,
  pending,
  onCancel,
  onConfirm,
}: {
  readonly preview: CascadeRevocationPreview | null;
  readonly botName: string;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={preview !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent data-slot="cascade-revocation-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke /{preview?.rootSlug}?</AlertDialogTitle>
          <AlertDialogDescription>
            {botName} stops using it. Skills forked from it go back to their last trusted version or
            turn off. This can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {preview && (
          <div className="flex flex-col gap-1.5 rounded-card bg-fill-regular p-2.5 text-label">
            {preview.affectedSkills.map((item) => (
              <div
                key={item.skillId}
                data-slot="revocation-affected-row"
                data-skill-slug={item.slug}
                className="flex items-center justify-between gap-2"
              >
                <span className="truncate font-mono text-fg">/{item.slug}</span>
                <span className="flex-none text-fg-muted">
                  {item.action === "revert"
                    ? `Back to version ${item.revertToVersionNumber}`
                    : "Turns off"}
                </span>
              </div>
            ))}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            data-slot="confirm-cascade-revoke-button"
            onClick={onConfirm}
          >
            Revoke
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Skill detail sub-view of Bot home's card: loads the skill and wires Save, Restore, Fork to edit,
 * Export SKILL.md and Revoke… to the skills API. A fork opens as its own detail.
 */
export function SkillDetailView({
  environmentId,
  botId,
  botName,
  slug,
  onBack,
  onOpenSkill,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly slug: string;
  readonly onBack: () => void;
  readonly onOpenSkill: (slug: string) => void;
}) {
  const { saveSkill, forkOfficial, exportSkill, previewRevocation, executeRevocation } =
    useBotSkills(environmentId, botId);
  const detailQuery = useSkillDetail(environmentId, botId, slug);
  const now = useNow();
  const [revocationPreview, setRevocationPreview] = useState<CascadeRevocationPreview | null>(null);
  const detail = detailQuery.data?.skill;

  if (!detail) {
    return (
      <>
        <BotHomeCardBar backLabel="Back to Materials" onBack={onBack}>
          <h2 className={cn(BOT_HOME_BAR_TITLE_CLASS, "font-mono font-medium")}>/{slug}</h2>
        </BotHomeCardBar>
        <BotHomeCardBody className="items-start gap-1">
          <p className="m-0 px-1 text-label text-fg-subtle">
            {detailQuery.isError ? "Could not load this skill." : "Loading…"}
          </p>
          {detailQuery.isError && (
            <button
              type="button"
              onClick={() => void detailQuery.refetch()}
              className={cn(BOT_SETTINGS_TEXT_ACTION_CLASS, "mr-0")}
            >
              Try again
            </button>
          )}
        </BotHomeCardBody>
      </>
    );
  }

  const skill = detail;
  const busy =
    saveSkill.isPending ||
    forkOfficial.isPending ||
    exportSkill.isPending ||
    previewRevocation.isPending ||
    executeRevocation.isPending;

  function handleSave(draft: SkillDraft) {
    saveSkill.mutate(
      { slug: skill.slug, ...draft, references: skill.references, userAuthoredDescription: true },
      {
        onSuccess(res) {
          toast.success(`Saved /${skill.slug} as version ${res.version.versionNumber}`);
        },
        onError() {
          toast.error(`Could not save /${skill.slug}.`);
        },
      },
    );
  }

  function handleRestore(version: SkillVersionRecord) {
    // Restore saves the older content as a new version; its description keeps its own authorship.
    saveSkill.mutate(
      {
        slug: skill.slug,
        name: version.name,
        description: version.description,
        body: parseSkillMarkdown(version.skillMarkdown).body,
        references: version.references,
        userAuthoredDescription: version.userAuthoredDescription,
      },
      {
        onSuccess(res) {
          toast.success(
            `Restored version ${version.versionNumber} as version ${res.version.versionNumber}`,
          );
        },
        onError() {
          toast.error(`Could not restore version ${version.versionNumber}.`);
        },
      },
    );
  }

  function handleFork() {
    forkOfficial.mutate(
      { officialSlug: skill.slug },
      {
        onSuccess(res) {
          toast.success(`Forked /${res.skill.slug}`);
          onOpenSkill(res.skill.slug);
        },
        onError() {
          toast.error("Could not fork this Official skill.");
        },
      },
    );
  }

  function handleExport() {
    exportSkill.mutate(
      { slugOrId: skill.slug },
      {
        onSuccess(res) {
          downloadSkillMarkdown(res.bundle.slug, res.bundle.skillMarkdown);
          toast.success(`Exported /${res.bundle.slug}`);
        },
        onError() {
          toast.error("Could not export SKILL.md.");
        },
      },
    );
  }

  function handleRequestRevoke() {
    previewRevocation.mutate(
      { skillId: skill.id },
      {
        onSuccess(res) {
          setRevocationPreview(res.preview);
        },
        onError() {
          toast.error("Could not check which skills a revoke affects.");
        },
      },
    );
  }

  function handleConfirmRevoke() {
    if (!revocationPreview) return;
    executeRevocation.mutate(
      { skillId: revocationPreview.rootSkillId, reason: "Revoked from Bot home" },
      {
        onSuccess(res) {
          setRevocationPreview(null);
          const count = res.result.affectedSkills.length;
          toast.success(`Revoked ${count} ${count === 1 ? "skill" : "skills"}`);
          onBack();
        },
        onError() {
          toast.error("Could not revoke this skill.");
        },
      },
    );
  }

  return (
    <>
      <SkillDetailSurface
        key={`${detail.id}:${detail.activeVersionNumber}`}
        detail={detail}
        botName={botName}
        now={now}
        saving={saveSkill.isPending}
        busy={busy}
        onBack={onBack}
        onSave={handleSave}
        onFork={handleFork}
        onExport={handleExport}
        onRequestRevoke={handleRequestRevoke}
        onRestore={handleRestore}
      />
      <SkillRevokeDialog
        preview={revocationPreview}
        botName={botName}
        pending={executeRevocation.isPending}
        onCancel={() => setRevocationPreview(null)}
        onConfirm={handleConfirmRevoke}
      />
    </>
  );
}
