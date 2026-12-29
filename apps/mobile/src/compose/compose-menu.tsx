import { Platform, Pressable, Text, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { AgentMark, Icon, SheetScrollView, SpaceMark } from "../ui/index.ts";
import type { ComposePlace } from "./compose-places.ts";
import type { ComposeAgent } from "./start-terminal.ts";

// What the two chips of the sheet for something new offer (board IOSCompose, states `agents` and `spaces`). The list
// takes the place of the text, because a sheet cuts off what stands over its edge.

/** The agents of `New terminal` on the desktop, in its order (decision 0229). */
export const COMPOSE_AGENTS: readonly {
  readonly agent: ComposeAgent;
  readonly name: string;
  /** On the chip and in the placeholder. */
  readonly short: string;
}[] = [
  { agent: "claude", name: "Claude Code", short: "Claude" },
  { agent: "codex", name: "Codex", short: "Codex" },
  { agent: "opencode", name: "OpenCode", short: "OpenCode" },
  { agent: "antigravity", name: "Antigravity", short: "Antigravity" },
  { agent: "pi", name: "Pi", short: "Pi" },
  { agent: "shell", name: "No agent", short: "No agent" },
];

const ROW = `${Platform.OS === "android" ? "min-h-[48px]" : "min-h-[46px]"} w-full flex-row items-center gap-[14px] px-[4px] py-[6px] active:opacity-60`;

function Row({
  mark,
  name,
  note = "",
  on,
  onPress,
  testID,
}: {
  readonly mark: React.ReactNode;
  readonly name: string;
  readonly note?: string;
  readonly on: boolean;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      onPress={onPress}
      className={ROW}
      testID={testID}
    >
      {mark}
      <Text numberOfLines={1} className="min-w-0 flex-1 text-title text-fg">
        {name}
      </Text>
      {note !== "" && <Text className="text-body text-fg-muted">{note}</Text>}
      {on && <Icon accessible={false} name="checkmark" size={18} color={colors.fg} />}
    </Pressable>
  );
}

export function AgentMenu({
  chosen,
  onChoose,
}: {
  readonly chosen: ComposeAgent;
  readonly onChoose: (agent: ComposeAgent) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Who does it" testID="compose-agents">
      {COMPOSE_AGENTS.map(({ agent, name }) => (
        <View key={agent}>
          {agent === "shell" && <View className="mx-[4px] my-[5px] h-px bg-line-hair" />}
          <Row
            mark={<AgentMark agent={agent === "shell" ? null : agent} size={22} />}
            name={name}
            on={agent === chosen}
            onPress={() => onChoose(agent)}
            testID={`compose-agent-${agent}`}
          />
        </View>
      ))}
    </View>
  );
}

export function PlaceMenu({
  places,
  chosen,
  onChoose,
}: {
  readonly places: readonly ComposePlace[];
  readonly chosen: string | undefined;
  readonly onChoose: (key: string) => void;
}) {
  const { height } = useWindowDimensions();
  return (
    <SheetScrollView
      style={{ maxHeight: height / 2 }}
      accessibilityRole="radiogroup"
      accessibilityLabel="Where it runs"
      testID="compose-places"
    >
      {places.map((place, at) => (
        <View key={place.key}>
          {places[at - 1]?.environmentId !== place.environmentId && (
            <View className="flex-row gap-[8px] px-[4px] pb-[2px] pt-[10px]">
              <Text accessibilityRole="header" className="flex-1 text-body text-fg-muted">
                {place.computer}
              </Text>
              {!place.online && <Text className="text-body text-fg-muted">Offline</Text>}
            </View>
          )}
          <Row
            mark={
              place.index === undefined ? null : (
                <SpaceMark index={place.index} quiet={!place.online} size={20} />
              )
            }
            name={place.name}
            on={place.key === chosen}
            onPress={() => onChoose(place.key)}
            testID={`compose-place-${place.key}`}
          />
        </View>
      ))}
    </SheetScrollView>
  );
}
