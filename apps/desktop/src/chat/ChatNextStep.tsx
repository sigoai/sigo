import type { Accessor } from "nsh";
import { View } from "nsh";

import { CapsuleButton } from "../ui/index.ts";

/** What the row above the card offers (decision 0169). */
export type NextStep = "finished" | "next" | "none";

/** What a person can ask of a finished turn. The agent gets these words and nothing more. */
export const FINISHED_WORDS = ["Open a pull request", "Explain it to me"] as const;

export interface ChatNextStepProps {
  readonly step: Accessor<NextStep>;
  /** Who waits next. */
  readonly nextName: Accessor<string>;
  /** Whether number keys answer now. They are shown only while they work. */
  readonly keysWork: Accessor<boolean>;
  readonly onSay: (words: string) => void;
  readonly onNext: () => void;
}

/** The fill of these buttons is translucent, and the conversation scrolls behind them. */
const GROUND = "rounded-(--radius-capsule) bg-surface-pane";

/** What a finished turn or an answer leads to, right above the card at the bottom of a chat. */
export function ChatNextStep(props: ChatNextStepProps) {
  return (
    <If when={props.step() !== "none"}>
      <View
        testID="chat-next-step"
        role="group"
        accessibilityLabel="Next step"
        class="flex-row flex-wrap gap-2 pb-1.5"
      >
        {() =>
          props.step() === "finished" ? (
            FINISHED_WORDS.map((words, index) => (
              <View class={GROUND}>
                <CapsuleButton
                  testID={`chat-next-${index + 1}`}
                  size="lg"
                  tone={index === 0 ? "primary" : "filled"}
                  label={words}
                  keys={props.keysWork() ? String(index + 1) : ""}
                  onPress={() => props.onSay(words)}
                />
              </View>
            ))
          ) : (
            <View class={GROUND}>
              <CapsuleButton
                testID="chat-next-waiting"
                size="lg"
                tone="filled"
                needsYou
                label={`Next: ${props.nextName()}`}
                keys="⇧⌘J"
                onPress={props.onNext}
              />
            </View>
          )
        }
      </View>
    </If>
  );
}
