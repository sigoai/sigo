import { type Accessor, type JSX, View } from "nsh";

import { CapsuleButton } from "../ui/index.ts";
import { FINISHED_WORDS, type NextStep } from "./next-step.ts";

export interface ChatNextStepProps {
  readonly step: Accessor<NextStep>;
  /** The short question and its buttons. */
  readonly request: () => JSX.Element;
  /** Who waits next, or empty when nobody else does. */
  readonly nextName: Accessor<string>;
  readonly disabled: Accessor<boolean>;
  /** Whether number keys answer now. They are shown only while they work. */
  readonly keysWork: Accessor<boolean>;
  readonly onSay: (words: string) => void;
  readonly onNext: () => void;
}

/**
 * What comes next, always right above the message field (`ChatThread`, decision 0169). After an
 * answer with nobody else waiting there is nothing to offer: the tab stays (decision 0179).
 */
export function ChatNextStep(props: ChatNextStepProps) {
  const buttons = () => {
    if (props.step() === "finished") {
      return FINISHED_WORDS.map((words, index) => (
        <CapsuleButton
          testID={`chat-next-${index + 1}`}
          size="lg"
          tone={index === 0 ? "primary" : "filled"}
          label={words}
          keys={props.keysWork() ? String(index + 1) : ""}
          disabled={props.disabled()}
          onPress={() => props.onSay(words)}
        />
      ));
    }
    return (
      <CapsuleButton
        testID="chat-next-waiting"
        size="lg"
        tone="filled"
        needsYou
        label={`Next: ${props.nextName()}`}
        keys="⇧⌘J"
        onPress={props.onNext}
      />
    );
  };

  const isEmpty = () =>
    props.step() === "none" || (props.step() === "next" && props.nextName() === "");

  return (
    <View>
      {() =>
        isEmpty() ? null : (
          <View
            testID="chat-next-step"
            role="group"
            accessibilityLabel="Next step"
            class="px-4 pt-1 pb-2.5"
          >
            {props.step() === "ask" ? (
              props.request()
            ) : (
              <View class="flex-row flex-wrap gap-2">{buttons()}</View>
            )}
          </View>
        )
      }
    </View>
  );
}
