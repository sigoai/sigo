import {
  type Lendable,
  type LendDialogView,
  lendDialogView,
  type LendProgress,
  type LendStep,
} from "@sigo/commands/lending";
import { type Accessor, computed, effect, signal, Text, untracked } from "nsh";
import {
  type LendingBotVm,
  type SidebarInboxSliceVm,
  SigoInbox,
  type TerminalTargetVm,
} from "sigo-native";

import { BotMark, Dialog, DialogBody, type DialogMainAction, RowChoices } from "../ui/index.ts";
import { entryOf, type LendEntry, lendAsked, nativeLendActions, sayLent } from "./lending.ts";

export type LendCalls = Pick<typeof SigoInbox, "checkLendable" | "lendTerminal">;

export interface LendDialogHostProps {
  readonly inbox: Accessor<SidebarInboxSliceVm | undefined>;
  readonly isThisComputer: (environmentId: string) => boolean;
  /** Goes to what a terminal needs before it can be lent. */
  readonly onStep: (step: Exclude<LendStep, "takeBack">, entry: LendEntry) => void;
  /** What asks the computer, for fixtures. */
  readonly calls?: LendCalls;
  readonly nowMs?: () => number;
}

/** The one step between `Lend to a Bot…` and the loan (board LendDialog). Mounted once. */
export function LendDialogHost(props: LendDialogHostProps) {
  return (
    <>
      {() => {
        const entry = lendAsked();
        return entry?.target.kind === "terminal" ? (
          <LendDialog {...props} entry={entry} target={entry.target} />
        ) : null;
      }}
    </>
  );
}

function LendDialog(
  props: LendDialogHostProps & { readonly entry: LendEntry; readonly target: TerminalTargetVm },
) {
  const { entry, target } = props;
  const calls = props.calls ?? SigoInbox;
  const live = entryOf(props.inbox, () => target);
  const offline = computed(() => (live() ?? entry).computerOffline);
  const lendable = signal<Lendable<LendingBotVm> | undefined>(undefined);
  const progress = signal<LendProgress>("checking");
  const chosenBotId = signal<string | undefined>(undefined);
  /** The click that nobody confirmed yet. Sent again, it counts once. */
  const click = signal<{ readonly botId: string; readonly id: string } | null>(null);

  const isOpen = () => untracked(lendAsked) === entry;
  const close = () => {
    if (isOpen()) lendAsked.set(null);
  };
  const check = async (after: "ready" | "refused" = "ready") => {
    progress.set("checking");
    try {
      const answer = await calls.checkLendable(target);
      const { reason = null, loan = null } = answer;
      lendable.set({ ...answer, reason, loan });
      progress.set(after);
    } catch {
      progress.set("unconfirmed");
    }
  };
  // Also when the computer comes back while the dialog is open.
  effect(() => {
    if (!offline()) untracked(() => void check());
  });

  const view = computed(() =>
    lendDialogView<LendingBotVm>({
      terminal: entry.title,
      computer: entry.computerName,
      offline: offline(),
      progress: progress(),
      lendable: lendable(),
      chosenBotId: chosenBotId(),
      now: (props.nowMs ?? Date.now)(),
    }),
  );

  const lend = async (bot: LendingBotVm) => {
    const last = click();
    const { id } = last?.botId === bot.botId ? last : { id: crypto.randomUUID() };
    click.set({ botId: bot.botId, id });
    progress.set("lending");
    const result = await calls
      .lendTerminal(target, bot.botId, id)
      .catch(() => "unconfirmed" as const);
    if (result === "unconfirmed") {
      progress.set("unconfirmed");
      return;
    }
    click.set(null);
    if (result === "refused") {
      // The terminal changed since the question. The computer says how.
      void check("refused");
      return;
    }
    close();
    sayLent(entry.title, bot, target.environmentId);
  };

  const step = (next: LendStep) => {
    close();
    const loan = lendable()?.loan;
    if (next !== "takeBack") props.onStep(next, entry);
    else if (loan) {
      const { botName } = loan;
      nativeLendActions.takeBack({
        ...entry,
        loan: { botId: "", botName, avatar: { seed: 0, tone: 1 }, answering: false },
      });
    }
  };

  const problem = computed(() => {
    const shown = view();
    return shown.kind === "lend" ? shown.problem : undefined;
  });
  const action = computed<DialogMainAction | undefined>(() => {
    const shown = view();
    if (shown.kind === "cannot") {
      const { next } = shown;
      // Another computer is updated on that computer; the words say so.
      if (!next || (next.step === "updateSigo" && !props.isThisComputer(target.environmentId)))
        return undefined;
      return {
        label: next.label,
        testID: `lend-step-${next.step}`,
        onPress: () => step(next.step),
        ...(next.step === "takeBack" && { tone: "filled" as const }),
      };
    }
    const { button, chosen } = shown;
    return {
      label: button.label,
      testID: "lend-confirm",
      ...(progress() === "lending" ? { busy: button.label } : { waiting: button.off }),
      onPress: () => {
        if (chosen) void lend(chosen);
        else void check();
      },
    };
  });

  const cancelLabel = computed(() => {
    const main = action();
    return main && main.tone !== "filled" ? "Cancel" : "Close";
  });
  // One object, so that the button is not built again whenever the action changes.
  const cancel = {
    testID: "lend-cancel",
    get label() {
      return cancelLabel();
    },
    onPress: close,
  };

  return (
    <Dialog
      open
      overMain
      size="question"
      closeOnEscape
      // It does not follow the title: a new name would build the whole dialog again.
      accessibilityLabel={`Lend ${entry.title} to a Bot`}
      testID="lend-dialog"
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <DialogBody
        title={view().title}
        titleTestID="lend-title"
        description={view().text}
        problem={problem()}
        problemTestID="lend-problem"
        cancel={cancel}
        action={action()}
        details={() => <LendDetails view={view} onChoose={(botId) => chosenBotId.set(botId)} />}
      />
    </Dialog>
  );
}

/** Which Bot, when there are several, and what the person has to know first. */
function LendDetails(props: {
  readonly view: Accessor<LendDialogView<LendingBotVm>>;
  readonly onChoose: (botId: string) => void;
}) {
  const shown = computed(() => {
    const view = props.view();
    return view.kind === "lend" ? view : null;
  });
  const bots = computed(() =>
    (shown()?.bots ?? []).map((bot) => ({ id: bot.botId, name: bot.name, avatar: bot.avatar })),
  );
  return (
    <>
      {() =>
        bots().length > 1 ? (
          <RowChoices
            label="Bot"
            options={bots()}
            value={shown()?.chosen?.botId ?? ""}
            mark={({ avatar }) => <BotMark seed={avatar.seed} tone={avatar.tone} />}
            onChange={props.onChoose}
          />
        ) : null
      }
      <Each of={shown()?.notes ?? []} key={(note) => note}>
        {(note) => (
          <Text
            testID="lend-note"
            class="mt-3.5 text-(--text-body) leading-[20px] font-medium text-fg"
          >
            {note()}
          </Text>
        )}
      </Each>
    </>
  );
}
