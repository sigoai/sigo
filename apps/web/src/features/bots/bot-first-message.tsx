import { BOT_CONVERSATION_STARTERS, DEFAULT_GUARDRAILS_SUMMARY } from "@sigo/bots/contract";
import { Shield } from "lucide-react";

/**
 * First-message starters and default guardrails summary rendered for a newly created Bot
 * before the first user message (DeskBotNew board `step=firstMessage`).
 */
export function BotFirstMessagePrompts({
  disabled = false,
  onSelectStarter,
  onViewGuardrails,
}: {
  readonly disabled?: boolean | undefined;
  readonly onSelectStarter: (starter: string) => void;
  readonly onViewGuardrails: () => void;
}) {
  return (
    <>
      <div
        role="group"
        aria-label="Starters"
        data-slot="bot-starters"
        className="flex flex-col items-start gap-2"
      >
        {BOT_CONVERSATION_STARTERS.map((starter) => (
          <button
            key={starter}
            type="button"
            data-slot="bot-starter-button"
            disabled={disabled}
            onClick={() => onSelectStarter(starter)}
            className="min-h-8.5 cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 py-1.5 text-left text-body-lg text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-not-allowed disabled:opacity-50"
          >
            {starter}
          </button>
        ))}
      </div>

      <p
        data-slot="bot-first-message-guardrails"
        className="m-0 flex items-center gap-1.5 text-label text-fg-muted"
      >
        <Shield aria-hidden="true" className="size-3.5 flex-none" />
        <span>{DEFAULT_GUARDRAILS_SUMMARY}</span>
        <button
          type="button"
          data-slot="bot-guardrails-view-button"
          onClick={onViewGuardrails}
          className="flex-none cursor-pointer border-0 bg-transparent p-0 text-label font-medium text-accent underline underline-offset-2 transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          View
        </button>
      </p>
    </>
  );
}
