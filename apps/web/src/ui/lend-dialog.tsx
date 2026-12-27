import type { LendingBot } from "@sigo/bots/contract";
import type { LendDialogView, LendStep } from "@sigo/commands/lending";
import { useRef } from "react";

import { BotAvatar } from "./bot-avatar.tsx";
import { Button } from "./button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog.tsx";
import { cn } from "./lib/utils.ts";
import { RadioGroup, RadioGroupRow } from "./radio-group.tsx";

interface LendDialogProps {
  readonly open: boolean;
  readonly view: LendDialogView<LendingBot>;
  readonly onClose: () => void;
  readonly onChoose: (botId: string) => void;
  readonly onLend: () => void;
  /** The next step for a terminal that cannot be lent. */
  readonly onStep: (step: LendStep) => void;
  /** What this page cannot do for the person. The words above the button still say it. */
  readonly withoutSteps?: readonly LendStep[] | undefined;
}

/**
 * The one step between `Lend to a Bot…` and the loan, and the place that says why a terminal cannot
 * be lent (board LendDialog, design decision 0209).
 */
function LendDialog({
  open,
  view,
  onClose,
  onChoose,
  onLend,
  onStep,
  withoutSteps,
}: LendDialogProps) {
  const action = useRef<HTMLButtonElement>(null);
  const next = view.kind === "cannot" ? view.next : undefined;
  const step = next && !withoutSteps?.includes(next.step) ? next : undefined;
  const button = view.kind === "lend" ? view.button : step && { label: step.label, off: false };
  const quiet = step?.step === "takeBack";
  const press = () => {
    if (view.kind === "lend") {
      if (!view.button.off) onLend();
    } else if (step) onStep(step.step);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-slot="lend-dialog"
        showCloseButton={false}
        className="gap-0 bg-surface-popover p-6 text-body leading-5 sm:max-w-100"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          action.current?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.repeat) return;
          event.preventDefault();
          press();
        }}
      >
        <DialogTitle className="m-0 text-title leading-6 font-semibold wrap-anywhere">
          {view.title}
        </DialogTitle>
        <DialogDescription className="mt-1.5 text-body leading-5 text-pretty">
          {view.text}
        </DialogDescription>
        {view.kind === "lend" && (
          <>
            {view.bots.length > 1 && (
              <RadioGroup
                aria-label="Bot"
                value={view.chosen?.botId ?? ""}
                onValueChange={onChoose}
                className="-mx-2.5 mt-4 gap-0.5"
              >
                {view.bots.map((bot) => (
                  <RadioGroupRow
                    key={bot.botId}
                    value={bot.botId}
                    className="min-h-9 gap-2.5 px-2.5 data-[state=checked]:bg-fill-selected"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar {...bot.avatar} size="xs" className="size-4.5" />
                      <span className="min-w-0 truncate">{bot.name}</span>
                    </span>
                  </RadioGroupRow>
                ))}
              </RadioGroup>
            )}
            {view.notes.map((note) => (
              <p key={note} role="note" className="m-0 mt-3.5 font-medium text-pretty text-fg">
                {note}
              </p>
            ))}
            {view.problem && (
              <p role="status" className="m-0 mt-3.5 text-pretty text-danger">
                {view.problem}
              </p>
            )}
          </>
        )}
        <footer className="mt-5 flex justify-end gap-2">
          <Button
            ref={button ? undefined : action}
            type="button"
            variant={button ? "ghost" : "secondary"}
            className="h-8 text-body"
            onClick={onClose}
          >
            {button && !quiet ? "Cancel" : "Close"}
          </Button>
          {button && (
            // It stays focusable while it is off, so the keyboard is not lost until it is on.
            <Button
              ref={action}
              type="button"
              variant={quiet || button.off ? "secondary" : "primary"}
              aria-disabled={button.off || undefined}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              className={cn(
                "h-8 gap-2 text-body",
                button.off && "cursor-default text-fg-disabled hover:bg-fill-regular",
              )}
              onClick={press}
            >
              {button.label}
              {!quiet && !button.off && (
                <span aria-hidden="true" className="text-label font-normal opacity-60">
                  ⌘⏎
                </span>
              )}
            </Button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

export { LendDialog };
export type { LendDialogProps };
