import { computed, signal } from "nsh";

import { DialogBody } from "./DialogBody.tsx";
import { Dialog } from "./Overlays.tsx";

export interface Question {
  /** A verb and its object, such as `End 9 agents?`. */
  readonly title: string;
  /** What is lost and what stays. */
  readonly description: string;
  /** What the button does, and what it says while it does it. */
  readonly action: string;
  readonly busy: string;
  /** Rejects with an `Error` whose message says what to do when it did not work. */
  readonly onConfirm: () => Promise<void>;
}

const asked = signal<Question | null>(null);

/** Asks before something that cannot be undone (rule D10). What can be undone never asks. */
export function askOnce(question: Question): void {
  asked.set(question);
}

/** The one question of the main window. Mounted once, above everything. */
export function QuestionDialog() {
  return (
    <>
      {() => {
        const question = asked();
        return question ? <Asked question={question} /> : null;
      }}
    </>
  );
}

function Asked(props: { readonly question: Question }) {
  const question = props.question;
  const working = signal(false);
  const problem = signal("");
  const close = () => {
    if (asked() === question) asked.set(null);
  };
  const confirm = async () => {
    working.set(true);
    problem.set("");
    try {
      await question.onConfirm();
      close();
    } catch (error) {
      problem.set(error instanceof Error ? error.message : "That did not work. Try again.");
    } finally {
      working.set(false);
    }
  };
  const busy = computed(() => (working() ? question.busy : undefined));
  return (
    <Dialog
      open
      size="question"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={question.title}
      accessibilityDescription={question.description}
      testID="question"
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <DialogBody
        title={question.title}
        description={question.description}
        problem={problem() || undefined}
        problemTestID="question-problem"
        cancel={{ testID: "question-cancel", onPress: close }}
        action={{
          testID: "question-confirm",
          tone: "danger",
          label: question.action,
          busy: busy(),
          onPress: () => void confirm(),
        }}
      />
    </Dialog>
  );
}
