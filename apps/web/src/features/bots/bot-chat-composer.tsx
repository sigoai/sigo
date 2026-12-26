import type { BotModelReadiness, BotStatus } from "@sigo/bots/contract";
import type { SkillSummary } from "@sigo/skills/contract";
import { applySlashSkillSelection, parseSlashSkillInvocation } from "@sigo/skills/headless";
import { Check, Copy, Pause, Reply, X } from "lucide-react";
import type { RefObject } from "react";

import {
  Button,
  DropdownMenuItem,
  DropdownMenuLabel,
  MessageComposer,
  toast,
} from "../../ui/index.ts";
import { SlashSkillMenu } from "../skills/slash-skill-menu.tsx";
import { BotOfflineStrip, BotQuotaLockCard } from "./bot-chat-cards.tsx";
import { BotModelFix } from "./bot-model-fix-card.tsx";

export interface BotChatWebhookUrl {
  readonly title: string;
  readonly url: string;
  readonly copied: boolean;
}

export interface BotComposerReplyingCard {
  readonly taskNumber?: number | undefined;
  readonly title: string;
}

export interface BotChatComposerProps {
  readonly inputRef?: RefObject<HTMLTextAreaElement | null> | undefined;
  readonly bot: {
    readonly id: string;
    readonly name: string;
    readonly status: BotStatus;
    readonly runtime: "local" | "cloud";
  };
  readonly environmentId: string;
  readonly canReadLive: boolean;
  readonly isQuotaExhausted: boolean;
  readonly isPaused: boolean;
  readonly isLocalOffline: boolean;
  readonly isFirstMessage: boolean;
  readonly modelNotReady: boolean;
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly resetTimeLabel: string | undefined;
  readonly computerName: string;
  readonly offlineQueuedCount: number;
  readonly activeTurn: { readonly turnId: string } | null;
  readonly stopping: boolean;
  readonly updatingBot: boolean;
  readonly composerDraft: string;
  readonly slashSuggestions: readonly SkillSummary[];
  readonly enabledSkills: readonly SkillSummary[];
  readonly replyingToCard: BotComposerReplyingCard | null;
  readonly claimedWebhookUrl: BotChatWebhookUrl | null;
  readonly onComposerDraftChange: (value: string) => void;
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
  readonly onTogglePause: () => void;
  readonly onOpenModelSettings: () => void;
  readonly onReplaceKey?: ((credentialId: string) => void) | undefined;
  readonly onViewPlans: () => void;
  readonly onMoveToCloud: () => void;
  readonly onMoveToLocal: () => void;
  readonly onClearReplyingToCard: () => void;
  readonly onClaimedWebhookUrlChange: (value: BotChatWebhookUrl | null) => void;
}

/**
 * Composer area: quota lock, paused notice, offline strip, model fix card, skill menu, one-time
 * webhook URL, quoted reply, and the message composer itself.
 */
export function BotChatComposer({
  inputRef,
  bot,
  environmentId,
  canReadLive,
  isQuotaExhausted,
  isPaused,
  isLocalOffline,
  isFirstMessage,
  modelNotReady,
  modelReadiness,
  resetTimeLabel,
  computerName,
  offlineQueuedCount,
  activeTurn,
  stopping,
  updatingBot,
  composerDraft,
  slashSuggestions,
  enabledSkills,
  replyingToCard,
  claimedWebhookUrl,
  onComposerDraftChange,
  onSend,
  onStop,
  onTogglePause,
  onOpenModelSettings,
  onReplaceKey,
  onViewPlans,
  onMoveToCloud,
  onMoveToLocal,
  onClearReplyingToCard,
  onClaimedWebhookUrlChange,
}: BotChatComposerProps) {
  return (
    // The session Chat's reading column (DeskBotChat board)
    <div className="mx-auto box-border flex w-full max-w-180 flex-none flex-col gap-2 px-3 pt-2.5 pb-3">
      {claimedWebhookUrl && (
        <div
          data-slot="chat-one-time-webhook-url"
          className="flex flex-col gap-2 rounded-card bg-status-attention-dim p-3 ring-1 ring-status-attention-ring"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-label font-semibold text-status-attention">
              One-time webhook URL ({claimedWebhookUrl.title})
            </span>
            <button
              type="button"
              aria-label="Dismiss one-time webhook URL"
              onClick={() => onClaimedWebhookUrlChange(null)}
              className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </div>
          <span className="text-caption text-fg-muted">
            Shown once only and never echoed in chat. Copy it now before dismissing.
          </span>
          <div className="flex items-center gap-2">
            <code
              data-slot="chat-one-time-webhook-url-value"
              className="min-w-0 flex-1 rounded-inner bg-surface-card px-2.5 py-1.5 font-mono text-caption break-all text-fg ring-1 ring-line-hair"
            >
              {claimedWebhookUrl.url}
            </code>
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(claimedWebhookUrl.url).then(() => {
                  onClaimedWebhookUrlChange({ ...claimedWebhookUrl, copied: true });
                  toast.success("Copied webhook URL.");
                });
              }}
            >
              {claimedWebhookUrl.copied ? (
                <Check aria-hidden="true" className="size-3.5 text-status-done" />
              ) : (
                <Copy aria-hidden="true" className="size-3.5" />
              )}
              <span>{claimedWebhookUrl.copied ? "Copied" : "Copy"}</span>
            </Button>
          </div>
        </div>
      )}
      {replyingToCard && !isPaused && (
        <div
          data-slot="bot-reply-quote-bar"
          className="flex items-center gap-2 rounded-capsule bg-fill-regular px-3.5 py-1.5 text-label text-fg-muted"
        >
          <Reply aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
          <span className="min-w-0 flex-1 truncate">
            Replying to{" "}
            {replyingToCard.taskNumber !== undefined ? `#${replyingToCard.taskNumber} ` : ""}
            {replyingToCard.title}
          </span>
          <button
            type="button"
            aria-label="Cancel quoted reply"
            onClick={onClearReplyingToCard}
            className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </div>
      )}

      {isQuotaExhausted ? (
        <BotQuotaLockCard
          botName={bot.name}
          resetTimeLabel={resetTimeLabel}
          onViewPlans={onViewPlans}
          onMoveBackToLocal={onMoveToLocal}
        />
      ) : isPaused ? (
        <section
          aria-label={`${bot.name} paused`}
          className="flex items-center justify-between gap-3 rounded-card bg-surface-popover px-4.5 py-3.5 shadow-rest ring-1 ring-line-hair"
        >
          <div className="flex items-center gap-3">
            <span className="grid size-8 flex-none place-items-center rounded-capsule bg-fill-regular text-fg-muted">
              <Pause aria-hidden="true" className="size-4" />
            </span>
            <div className="flex flex-col">
              <span className="text-body font-semibold text-fg">{bot.name} is paused</span>
              <span className="text-label text-fg-muted">
                History and Materials remain viewable. Resume to continue chatting.
              </span>
            </div>
          </div>
          <Button
            type="button"
            size="small"
            variant="primary"
            disabled={updatingBot || !canReadLive}
            onClick={onTogglePause}
          >
            Resume
          </Button>
        </section>
      ) : (
        <div className="flex flex-col gap-2">
          {isLocalOffline && (
            <BotOfflineStrip
              computerName={computerName}
              queuedCount={offlineQueuedCount}
              onMoveToCloud={onMoveToCloud}
            />
          )}
          {modelReadiness && (
            <BotModelFix
              environmentId={environmentId}
              botId={bot.id}
              botName={bot.name}
              runtime={bot.runtime === "cloud" ? "cloud" : "local"}
              readiness={modelReadiness}
              onOpenModelSettings={onOpenModelSettings}
              onReplaceKey={onReplaceKey}
            />
          )}
          <SlashSkillMenu
            suggestions={slashSuggestions}
            onSelect={(skill) =>
              onComposerDraftChange(applySlashSkillSelection(skill.slug, composerDraft))
            }
          />
          <MessageComposer
            inputRef={inputRef}
            label={`Message ${bot.name}`}
            actions={
              <>
                <DropdownMenuLabel>Skills</DropdownMenuLabel>
                {enabledSkills.length === 0 && (
                  <DropdownMenuItem disabled>No skills enabled</DropdownMenuItem>
                )}
                {enabledSkills.map((skill) => (
                  <DropdownMenuItem
                    key={skill.id}
                    onSelect={() => {
                      const invocation = parseSlashSkillInvocation(composerDraft);
                      onComposerDraftChange(
                        invocation
                          ? applySlashSkillSelection(skill.slug, composerDraft)
                          : `/${skill.slug} ${composerDraft.trimStart()}`,
                      );
                    }}
                  >
                    <span className="font-mono">/{skill.slug}</span>
                    {skill.tainted && (
                      <span className="text-caption text-status-attention">Untrusted</span>
                    )}
                  </DropdownMenuItem>
                ))}
              </>
            }
            disabled={!canReadLive}
            sendDisabled={modelNotReady && !replyingToCard}
            value={composerDraft}
            onValueChange={onComposerDraftChange}
            placeholder={
              replyingToCard
                ? `Reply to ${replyingToCard.title}…`
                : isFirstMessage
                  ? `Message ${bot.name}`
                  : "Assign work, type / to invoke a skill, or say a settings change"
            }
            onSend={onSend}
            onStop={canReadLive && !replyingToCard && (activeTurn || stopping) ? onStop : undefined}
            stopping={stopping}
          />
        </div>
      )}
    </div>
  );
}
