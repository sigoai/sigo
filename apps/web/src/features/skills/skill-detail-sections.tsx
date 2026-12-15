import type {
  SkillCreator,
  SkillDetail,
  SkillReferenceFile,
  SkillVersionRecord,
} from "@sigo/skills/contract";
import { Check, File } from "lucide-react";

import { cn, INSET_GROUP_CLASS, INSET_GROUP_DIVIDER_CLASS } from "../../ui/index.ts";
import { formatAgo } from "../bots/bot-home-card.tsx";
import {
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";

const GROUP_ROW_CLASS = "flex items-center gap-2.5 px-3 py-1.75";

function creatorLabel(createdBy: SkillCreator, botName: string): string {
  return { user: "You", bot: botName, import: "Imported", platform: "Sigo" }[createdBy];
}

/** Where an imported skill came from (`import:github.com/x` -> `github.com/x`); none for manual imports. */
export function skillImportSource(taintSource: string | undefined): string | undefined {
  if (!taintSource?.startsWith("import:")) return undefined;
  const source = taintSource.slice("import:".length);
  return source === "manual" || source === "directory" ? undefined : source;
}

/** Line under a skill's card bar: "Custom · version 3 · you edited 1d ago", "Official · version 1.0.0". */
export function skillMetaLine(detail: SkillDetail, botName: string, now: number): string {
  if (detail.sourceKind === "official") {
    return `Official · version ${detail.officialVersion ?? "1.0.0"}`;
  }
  if (detail.sourceKind === "checkout") return "Repository · read-only";
  const base = `${detail.tainted ? "Untrusted" : "Custom"} · version ${detail.activeVersionNumber}`;
  const current = detail.versions.find((version) => version.id === detail.activeVersionId);
  if (!current) return base;
  const change = {
    user: "you edited",
    bot: `${botName} edited`,
    import: "imported",
    platform: "created",
  }[current.createdBy];
  return `${base} · ${change} ${formatAgo(current.createdAt, now)}`;
}

function formatFileSize(content: string): string {
  const bytes = new TextEncoder().encode(content).length;
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

/** Reference files of a skill: file name in mono and its size. */
export function SkillReferenceFiles({ files }: { readonly files: readonly SkillReferenceFile[] }) {
  return (
    <BotSettingsSection label="Reference files" className="pt-1">
      <div className={INSET_GROUP_CLASS}>
        {files.map((file, index) => (
          <div
            key={file.path}
            className={cn(GROUP_ROW_CLASS, "min-h-10", index > 0 && INSET_GROUP_DIVIDER_CLASS)}
          >
            <File aria-hidden="true" className="size-3.75 flex-none text-fg-subtle" />
            <span className="min-w-0 flex-1 truncate font-mono text-body-sm text-fg">
              {file.path}
            </span>
            <span className="flex-none text-label text-fg-muted">
              {formatFileSize(file.content)}
            </span>
          </div>
        ))}
      </div>
    </BotSettingsSection>
  );
}

/**
 * Versions of a skill, newest first: the current one is marked "Current"; an older one offers
 * "Restore", which saves its content as a new version (decision 0139), unless it was revoked or
 * the skill is read-only.
 */
export function SkillVersions({
  detail,
  botName,
  now,
  restoreDisabled,
  onRestore,
}: {
  readonly detail: SkillDetail;
  readonly botName: string;
  readonly now: number;
  readonly restoreDisabled: boolean;
  readonly onRestore: (version: SkillVersionRecord) => void;
}) {
  const versions = detail.versions.toSorted((a, b) => b.versionNumber - a.versionNumber);
  return (
    <BotSettingsSection label="Versions" className="pt-1" data-slot="skill-version-history">
      <div className={INSET_GROUP_CLASS}>
        {versions.map((version, index) => {
          const title = `Version ${version.versionNumber}`;
          return (
            <div
              key={version.id}
              data-version-number={version.versionNumber}
              className={cn(GROUP_ROW_CLASS, "min-h-12", index > 0 && INSET_GROUP_DIVIDER_CLASS)}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body text-fg">{title}</span>
                <span className="truncate text-label text-fg-muted">
                  {creatorLabel(version.createdBy, botName)} · {formatAgo(version.createdAt, now)}
                </span>
              </span>
              {version.id === detail.activeVersionId ? (
                <span className="inline-flex flex-none items-center gap-1 text-label text-fg-muted">
                  <Check aria-hidden="true" className="size-3" />
                  Current
                </span>
              ) : version.revokedAt !== undefined ? (
                <span className="flex-none text-label text-fg-muted">Revoked</span>
              ) : (
                !detail.readOnly && (
                  <button
                    type="button"
                    aria-label={`Restore ${title}`}
                    disabled={restoreDisabled}
                    onClick={() => onRestore(version)}
                    className={BOT_SETTINGS_TEXT_ACTION_CLASS}
                  >
                    Restore
                  </button>
                )
              )}
            </div>
          );
        })}
      </div>
    </BotSettingsSection>
  );
}
