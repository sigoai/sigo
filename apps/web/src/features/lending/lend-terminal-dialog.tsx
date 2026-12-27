import type { LendingBot, LocalTask } from "@sigo/bots/contract";
import { useLendDialog, type LendingTarget } from "@sigo/bots/headless";
import { lendDialogView, type LendStep } from "@sigo/commands/lending";
import { useState } from "react";

import { LendDialog } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { browserDeviceLabel } from "../environment/device-label.ts";
import type { TerminalToLend } from "./lending-context.ts";

const newOperationId = () => `web_${crypto.randomUUID()}`;

/** `Lend <terminal>?`. Mounted for one terminal, so every opening asks the computer again. */
export function LendTerminalDialog({
  target,
  terminal: { reference, title },
  computer,
  offline,
  taskId,
  withoutSteps,
  onClose,
  onStep,
  onLent,
}: {
  readonly target: LendingTarget;
  readonly terminal: TerminalToLend;
  readonly computer: string;
  readonly offline: boolean;
  /** Lends for a Task that exists. */
  readonly taskId?: string | undefined;
  readonly withoutSteps?: readonly LendStep[] | undefined;
  readonly onClose: () => void;
  readonly onStep: (step: LendStep, botName: string) => void;
  readonly onLent: (bot: LendingBot, task: LocalTask) => void;
}) {
  const { coreId, terminalId } = reference;
  const now = useNow();
  const [chosenBotId, setChosenBotId] = useState<string>();
  const { lendable, progress, lend } = useLendDialog(
    target,
    { coreId, terminalId },
    { offline, deviceLabel: browserDeviceLabel().name, newOperationId, taskId },
  );
  const view = lendDialogView({
    terminal: title,
    computer,
    offline,
    progress,
    lendable,
    chosenBotId,
    now,
  });
  return (
    <LendDialog
      open
      view={view}
      withoutSteps={withoutSteps}
      onClose={onClose}
      onChoose={setChosenBotId}
      onStep={(step) => onStep(step, lendable?.loan?.botName ?? "")}
      onLend={() => {
        const bot = view.kind === "lend" ? view.chosen : undefined;
        lend(bot?.botId ?? "", (task) => {
          onClose();
          if (bot) onLent(bot, task);
        });
      }}
    />
  );
}
