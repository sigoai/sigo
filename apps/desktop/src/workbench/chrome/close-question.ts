import { type Accessor, effect, untracked } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

import { closeQuestion } from "../../sidebar/end-questions.ts";
import { askOnce, toast } from "../../ui/index.ts";
import { asksBeforeClosing, setAsksBeforeClosing } from "./closing-settings.ts";

const FAILED = "Could not close it. Check the computer and try again.";

/** The last question that was put to the person. A window that opens again does not repeat it. */
let asked = 0;

/**
 * Asks before a close that would end an agent at work, wherever the close came from. Who does not
 * want to be asked has the answer given at once (decision 0197).
 */
export function askBeforeClosing(
  layout: Accessor<LayoutShellSnapshot>,
  dispatch: (intent: Parameters<typeof SigoLayout.dispatch>[0]) => Promise<unknown> = (intent) =>
    SigoLayout.dispatch(intent),
): void {
  effect(() => {
    const question = layout().closeQuestion;
    if (!question || question.seq === asked) return;
    const { seq } = question;
    asked = seq;
    const close = async () => {
      await dispatch({ type: "answerCloseQuestion", seq, close: true });
    };
    if (!untracked(asksBeforeClosing)) {
      void close().catch(() => toast({ title: FAILED, tone: "danger" }));
      return;
    }
    askOnce({
      ...closeQuestion(question, () =>
        close().catch(() => {
          throw new Error(FAILED);
        }),
      ),
      onNeverAsk: () => setAsksBeforeClosing(false),
    });
  });
}
