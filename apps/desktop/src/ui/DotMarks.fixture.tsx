import { mount, setColorScheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  type AgentMarkState,
  BotMark,
  Button,
  EmptyArt,
  FoldTail,
  SpaceMark,
  type SpaceShape,
  StateMark,
  TabLight,
} from "./index.ts";

const STATES: readonly AgentMarkState[] = ["needs", "working", "done", "idle"];
const SHAPES: readonly SpaceShape[] = ["bottom-left", "center", "ring", "cross", "rise"];
/** Two tabs of a strip, to move the light between them. */
const TABS = [
  { x: 80, width: 180 },
  { x: 262, width: 132 },
] as const;

function DotMarksFixture() {
  const scheme = signal<"light" | "dark">("light");
  const front = signal(0);
  const working = signal(true);
  setColorScheme("light");
  const tab = () => TABS[front()] ?? TABS[0];
  return (
    <View class="flex-1 p-6 flex-col gap-4 bg-surface-ground">
      <View class="flex-row gap-2">
        <Button
          testID="scheme"
          label={`Theme: ${scheme()}`}
          onPress={() => {
            const next = scheme() === "light" ? "dark" : "light";
            scheme.set(next);
            setColorScheme(next);
          }}
        />
        <Button testID="next" label="Next tab" onPress={() => front.set(1 - front())} />
        <Button
          testID="work"
          label={working() ? "Working" : "Resting"}
          onPress={() => working.set(!working())}
        />
      </View>
      <View class="flex-row items-center gap-6">
        {STATES.map((state) => (
          <StateMark testID={`state-${state}`} state={state} />
        ))}
        {SHAPES.map((shape) => (
          <SpaceMark icon={{ color: "label-blue", shape }} working={working()} />
        ))}
        {[1, 2, 3, 4, 5].map((seed) => (
          <BotMark seed={seed} tone={seed} working={working()} row={seed - 1} />
        ))}
        <FoldTail testID="tail-needs" needs={2} working={0} />
        <FoldTail testID="tail-work" needs={0} working={working() ? 1 : 0} />
        <FoldTail testID="tail-both" needs={1} working={working() ? 3 : 0} size="sm" />
      </View>
      <View class="relative h-11 flex-row">
        <TabLight x={tab().x} width={tab().width} />
        {TABS.map((item, i) => (
          <View
            class={`absolute top-[9px] h-[26px] px-2.5 justify-center rounded-(--radius-row) corner-squircle ${front() === i ? "bg-surface-pane" : ""}`}
            style={{ left: item.x, width: item.width }}
          >
            <Text class="text-(--text-body) text-fg">{`Tab ${i + 1}`}</Text>
          </View>
        ))}
      </View>
      <View class="flex-row items-center gap-10">
        <View class="pt-[72px] pb-[84px]">
          <EmptyArt shape="mark" active={working()} />
        </View>
        <EmptyArt shape="terminal" />
        <EmptyArt shape="computer" />
      </View>
    </View>
  );
}

mount(() => (
  <Window id="fixture" title="Dot marks" defaultSize={{ width: 900, height: 640 }}>
    {() => <DotMarksFixture />}
  </Window>
));
