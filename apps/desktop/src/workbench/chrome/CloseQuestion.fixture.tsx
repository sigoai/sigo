import { mount, signal, Text, View } from "nsh";
import type { LayoutShellSnapshot } from "sigo-native";

import { Button, QuestionDialog } from "../../ui/index.ts";
import { askBeforeClosing } from "./close-question.ts";
import { asksBeforeClosing, setAsksBeforeClosing } from "./closing-settings.ts";

const seq = signal(0);
const answers = signal<readonly number[]>([]);

const layout = () =>
  ({
    closeQuestion:
      seq() === 0
        ? null
        : { seq: seq(), kind: "pane", name: "", working: ["Fix the login"], waiting: [] },
  }) as unknown as LayoutShellSnapshot;

function CloseQuestionFixture() {
  askBeforeClosing(layout, async (intent) => {
    if (intent.type !== "answerCloseQuestion") return;
    const { seq: answered } = intent;
    answers.set([...answers(), answered]);
  });
  return (
    <View class="flex-1 gap-2 bg-surface-ground">
      <Button testID="close-pane" label="Close a pane" onPress={() => seq.set(seq() + 1)} />
      <Button testID="ask-again" label="Turn on" onPress={() => setAsksBeforeClosing(true)} />
      <Text testID="answers">
        {() => `asks ${asksBeforeClosing()}, closed ${answers().join(" ") || "none"}`}
      </Text>
      <QuestionDialog />
    </View>
  );
}

mount(() => <CloseQuestionFixture />);
