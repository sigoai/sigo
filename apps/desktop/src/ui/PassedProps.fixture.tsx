import { mount, signal, Text, View } from "nsh";
import { Button as NshButton } from "nsh/base";
import { Window } from "nsh/desktop";

import { createSettled } from "../shell/settled.ts";
import { Button, IconButton, Tooltip } from "./index.ts";

let built = 0;
const noteBuilt = () => {
  built += 1;
};

function Hint(props: { readonly words: string }) {
  noteBuilt();
  return <Tooltip>{props.words}</Tooltip>;
}

/** What a control makes of the elements it is given, and how late a settled value comes. */
function App() {
  const made = signal(0);
  const shown = signal(false);
  const disabled = signal(false);
  const source = signal(0);
  const settled = createSettled(source, 50);
  return (
    <View class="flex-1 bg-surface-pane">
      <NshButton testID="show" onPress={() => shown.set(true)}>
        <Text>Show</Text>
      </NshButton>
      <NshButton testID="count" onPress={() => made.set(built)}>
        <Text>Count</Text>
      </NshButton>
      <NshButton testID="disable" onPress={() => disabled.set(true)}>
        <Text>Disable</Text>
      </NshButton>
      <NshButton
        testID="burst"
        onPress={() => {
          for (let i = 0; i < 5; i += 1) source.update((n) => n + 1);
        }}
      >
        <Text>Burst</Text>
      </NshButton>
      <Text testID="made">{`made ${made()}`}</Text>
      <Text testID="settled">{`settled ${settled()} of ${source()}`}</Text>
      {() =>
        shown() ? (
          <>
            <IconButton
              testID="icon"
              icon="x"
              accessibilityLabel="Close"
              disabled={disabled()}
              tooltip={<Hint words="Close" />}
            />
            <Button testID="plain" label="Save" tooltip={<Hint words="Save" />} />
          </>
        ) : null
      }
    </View>
  );
}

mount(() => <Window id="main">{App}</Window>);
