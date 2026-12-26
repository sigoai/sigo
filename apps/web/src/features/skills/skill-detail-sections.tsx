import type {
  SkillCreator,
  SkillDetail,
  SkillReferenceFile,
  SkillVersionRecord,
} from "@sigo/skills/contract";
import { Check } from "lucide-react";

import { formatAgo } from "../bots/bot-home-card.tsx";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";

function creatorLabel(createdBy: SkillCreator, botName: string): string {
  return { user: "You", bot: botName, import: "Imported", platform: "Sigo" }[createdBy];
}

/** Where an imported skill came from (`import:github.com/x` -> `github.com/x`); none for manual imports. */
export function skillImportSource(taintSource: string | undefined): string | undefined {
  if (!taintSource?.startsWith("import:")) return undefined;
  const source = taintSource.slice("import:".length);
  return source === "manual" || source === "directory" ? undefined : source;
}

/** Whose skill it is, when it is not your own. */
export function skillOrigin(detail: SkillDetail): string | undefined {
  if (detail.sourceKind === "official") {
    return `From Sigo, version ${detail.officialVersion ?? "1.0.0"}. It updates by itself.`;
  }
  if (detail.sourceKind === "checkout") return "From the repository. Change it there.";
  const source = skillImportSource(detail.taintSource);
  return source === undefined ? undefined : `Added from ${source}.`;
}

function formatFileSize(content: string): string {
  const bytes = new TextEncoder().encode(content).length;
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

/** Reference files of a skill: file name in mono and its size. */
export function SkillReferenceFiles({ files }: { readonly files: readonly SkillReferenceFile[] }) {
  return (
    <BotSettingsSection label="Files" className="-mx-2">
      {files.map((file) => (
        <div key={file.path} className={BOT_SETTINGS_ROW_CLASS}>
          <BotSettingsRowText title={file.path} />
          <span className="flex-none text-body text-fg-subtle">{formatFileSize(file.content)}</span>
        </div>
      ))}
    </BotSettingsSection>
  );
}

/**
 * Versions of a skill, newest first: the current one is marked "Current"; an older one offers
 * "Restore", which saves its content as a new version (decision 0142), unless it was revoked or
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
    <BotSettingsSection label="Versions" className="-mx-2" data-slot="skill-version-history">
      {versions.map((version) => {
        const title = `Version ${version.versionNumber}`;
        return (
          <div
            key={version.id}
            data-version-number={version.versionNumber}
            className={BOT_SETTINGS_ROW_CLASS}
          >
            <BotSettingsRowText
              title={title}
              sub={`${creatorLabel(version.createdBy, botName)} · ${formatAgo(version.createdAt, now)}`}
            />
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
                  className={BOT_SETTINGS_PILL_ACTION_CLASS}
                >
                  Restore
                </button>
              )
            )}
          </div>
        );
      })}
    </BotSettingsSection>
  );
}
