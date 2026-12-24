import { type Accessor, computed, signal } from "nsh";
import type { ComputerConflictSnapshot, ComputersSnapshot, SigoComputersModule } from "sigo-native";

import { Dialog, DialogBody, SettingsButton, SettingsNotice } from "../ui/index.ts";

type TakePlace = Pick<SigoComputersModule, "takeAccountPlace">;

/** The link that the person is asked about. A later refresh does not change what they agree to. */
interface Question {
  readonly name: string;
  readonly generation: string;
  /** Why it is asked again. */
  readonly note?: string;
}

const NO_ROOM = "Your account has no room for this computer. Remove one first, then try again.";

function otherOf(conflict: ComputerConflictSnapshot): Question | undefined {
  const { otherName: name, otherGeneration: generation } = conflict;
  return generation ? { name, generation } : undefined;
}

function whatHappened(conflict: ComputerConflictSnapshot): string {
  if (conflict.kind === "listedTwice") {
    const tense = conflict.otherOnline ? "is running too" : "was running too";
    return `Another Sigo on it ${tense}, as ${conflict.otherName}.`;
  }
  return otherOf(conflict)
    ? "Another Sigo running on it has its place."
    : "Another Sigo on it had its place and is gone now.";
}

/**
 * Two Sigos on this computer and one place in the account (decision 0190). Only the computer concerned shows it, and
 * nothing is replaced without an answer to the question.
 */
export function ComputerConflictNotice(props: {
  readonly computers: Accessor<ComputersSnapshot>;
  readonly actions: TakePlace;
}) {
  const asking = signal<Question | undefined>(undefined);
  const adding = signal(false);
  const problem = signal("");

  /** Nobody has the place any more, so there is nothing to ask. */
  async function add() {
    adding.set(true);
    problem.set("");
    const result = await props.actions.takeAccountPlace("").catch(() => undefined);
    adding.set(false);
    if (result?.outcome === "changed") {
      asking.set({ name: result.otherName, generation: result.otherGeneration });
    } else if (result?.outcome === "full") problem.set(NO_ROOM);
    else if (result?.outcome !== "done")
      problem.set("It was not added. Check your network, then try again.");
  }

  const press = (conflict: ComputerConflictSnapshot) => {
    const other = otherOf(conflict);
    if (other) asking.set(other);
    else void add();
  };
  const label = (conflict: ComputerConflictSnapshot) => {
    if (adding()) return "Adding…";
    if (conflict.kind === "listedTwice") return "Keep this one…";
    return otherOf(conflict) ? "Use this one…" : "Use this one";
  };

  // Fragments flatten, so NSH runs this child again with every refresh of the list. Without the memo that builds the
  // open dialog again, which loses its progress and its error.
  const dialog = computed(() => {
    const question = asking();
    return question ? (
      <ReplaceComputerDialog
        question={question}
        actions={props.actions}
        onChanged={(next) => asking.set(next)}
        onClose={() => asking.set(undefined)}
      />
    ) : null;
  });

  return (
    <>
      {() => {
        const { conflict } = props.computers();
        return conflict ? (
          <SettingsNotice
            testID="desktop-computer-conflict"
            title={
              conflict.kind === "listedTwice"
                ? "This computer is listed twice"
                : "This computer is not in your account"
            }
            description={problem() || whatHappened(conflict)}
          >
            <SettingsButton
              testID="desktop-computer-conflict-answer"
              variant="primary"
              label={label(conflict)}
              disabled={adding()}
              onPress={() => press(conflict)}
            />
          </SettingsNotice>
        ) : null;
      }}
      {dialog()}
    </>
  );
}

function ReplaceComputerDialog(props: {
  readonly question: Question;
  readonly actions: TakePlace;
  /** Another Sigo has the place by now, which is another question. */
  readonly onChanged: (question: Question) => void;
  readonly onClose: () => void;
}) {
  const { name, generation, note } = props.question;
  const busy = signal(false);
  const problem = signal(note ?? "");

  async function replace() {
    busy.set(true);
    problem.set("");
    const result = await props.actions.takeAccountPlace(generation).catch(() => undefined);
    busy.set(false);
    if (result?.outcome === "done") props.onClose();
    else if (result?.outcome === "changed") {
      props.onChanged({
        name: result.otherName,
        generation: result.otherGeneration,
        note: `Nothing was replaced. ${result.otherName} has the place now.`,
      });
    } else if (result?.outcome === "full") problem.set(NO_ROOM);
    else problem.set("It was not replaced. Check your network, then try again.");
  }

  const title = `Replace ${name}?`;
  return (
    <Dialog
      open
      size="question"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={title}
      testID="desktop-computer-replace-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBody
        title={title}
        description="It leaves your account and your phone can't reach it any more. Everything on it stays, and its agents keep running."
        problem={problem() || undefined}
        problemTestID="desktop-computer-replace-error"
        cancel={{ testID: "desktop-computer-replace-cancel", onPress: () => props.onClose() }}
        action={{
          testID: "desktop-computer-replace-confirm",
          tone: "danger",
          label: "Replace",
          busy: busy() ? "Replacing…" : undefined,
          onPress: () => void replace(),
        }}
      />
    </Dialog>
  );
}
