// Lending the terminals of every computer, for the whole app (board IOSLend, decision 0209).
import type { LocalTask } from "@sigo/bots/contract";
import { useLendDialog, useTakeBack, type LendingTarget } from "@sigo/bots/headless";
import { lendDialogView, lentNotice, takenBackNotice, type LendStep } from "@sigo/commands/lending";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { randomUUID } from "expo-crypto";
import { useState, type ReactNode } from "react";
import { AccessibilityInfo, Alert } from "react-native";

import { mobileBotTarget } from "../bots/mobile-bot-target.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { isOffline } from "../inbox/inbox-view.ts";
import { useNow } from "../inbox/use-now.ts";
import { LendSheet, Sheet, useSheetWith } from "../ui/index.ts";
import { LendingContext, type TerminalToLend } from "./lending-context.ts";

/** A phone cannot update Sigo on a computer; the words of the sheet say where to do it. */
const WITHOUT_STEPS = ["updateSigo"] as const;

function computerOf(inboxes: readonly ComputerInbox[], environmentId: string) {
  const inbox = inboxes.find(({ computer }) => computer.id === environmentId);
  return { name: inbox?.computer.name ?? "This computer", offline: !inbox || isOffline(inbox) };
}

export interface LendingPlaces {
  readonly openTerminal: (reference: TerminalReference, title: string) => void;
  readonly newBot: () => void;
  readonly newTerminal: () => void;
}

export function LendingHost({
  service,
  places,
  children,
}: {
  readonly service: URL | undefined;
  readonly places: LendingPlaces;
  readonly children: ReactNode;
}) {
  const sheet = useSheetWith<TerminalToLend>();
  const sendTakeBack = useTakeBack(randomUUID);

  function takeBack({ reference, title }: TerminalToLend, botName: string) {
    if (!service) return;
    const { coreId, environmentId, terminalId } = reference;
    const { name, offline } = computerOf(accountInboxesStore.getState(), environmentId);
    if (offline) {
      Alert.alert("Computer offline", `You can take back ${title} when ${name} is back.`);
      return;
    }
    sendTakeBack(
      mobileBotTarget(service, environmentId),
      { coreId, terminalId },
      {
        onDone: () => AccessibilityInfo.announceForAccessibility(takenBackNotice(title, botName)),
        onError: () =>
          Alert.alert(
            "Not confirmed",
            `${name} did not confirm it. Check the connection and take back ${title} again.`,
          ),
      },
    );
  }

  const terminal = sheet.subject;
  return (
    <LendingContext
      value={
        service && {
          lend: (chosen) => void sheet.present(chosen),
          takeBack,
          newTerminal: places.newTerminal,
        }
      }
    >
      {children}
      <Sheet controller={sheet.controller} testID="lend-terminal-sheet">
        {service && terminal && (
          <LendTerminal
            key={JSON.stringify(terminal.reference)}
            target={mobileBotTarget(service, terminal.reference.environmentId)}
            terminal={terminal}
            withoutSteps={WITHOUT_STEPS}
            onLent={(botName) => {
              sheet.controller.cancel();
              AccessibilityInfo.announceForAccessibility(lentNotice(terminal.title, botName));
            }}
            onStep={(step, botName) => {
              sheet.controller.cancel();
              if (step === "takeBack") takeBack(terminal, botName);
              else if (step === "newBot") places.newBot();
              else if (step === "newTerminal") places.newTerminal();
              else places.openTerminal(terminal.reference, terminal.title);
            }}
          />
        )}
      </Sheet>
    </LendingContext>
  );
}

/** Mounted with its sheet, so every opening asks the computer again. */
export function LendTerminal({
  target,
  terminal: { reference, title },
  taskId,
  withoutSteps,
  onLent,
  onStep,
}: {
  readonly target: LendingTarget;
  readonly terminal: TerminalToLend;
  /** Lends for a Task that exists. */
  readonly taskId?: string | undefined;
  readonly withoutSteps?: readonly LendStep[] | undefined;
  readonly onLent: (botName: string, task: LocalTask) => void;
  readonly onStep: (step: LendStep, botName: string) => void;
}) {
  const now = useNow();
  const inboxes = useStore(accountInboxesStore, (shown) => shown);
  const { name, offline } = computerOf(inboxes, reference.environmentId);
  const [chosenBotId, setChosenBotId] = useState<string>();
  const { coreId, terminalId } = reference;
  const { lendable, progress, lend } = useLendDialog(
    target,
    { coreId, terminalId },
    { offline, deviceLabel: mobileDeviceLabel().name, newOperationId: randomUUID, taskId },
  );
  const view = lendDialogView({
    terminal: title,
    computer: name,
    offline,
    progress,
    lendable,
    chosenBotId,
    now,
  });
  return (
    <LendSheet
      view={view}
      withoutSteps={withoutSteps}
      onChoose={setChosenBotId}
      onLend={() => {
        const bot = view.kind === "lend" ? view.chosen : undefined;
        lend(bot?.botId ?? "", (task) => onLent(bot?.name ?? "", task));
      }}
      onStep={(step) => onStep(step, lendable?.loan?.botName ?? "")}
    />
  );
}
