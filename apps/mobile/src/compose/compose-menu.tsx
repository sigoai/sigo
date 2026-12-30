import { Platform, Pressable, Text, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  AgentMark,
  Icon,
  SettingsGroup,
  SettingsRow,
  SheetScrollView,
  Skeleton,
  SpaceMark,
} from "../ui/index.ts";
import { COMPOSE_DEFAULT, type ComposeModelOptions } from "./compose-models.ts";
import type { ComposePlace } from "./compose-places.ts";
import type { ComposeAgent } from "./start-terminal.ts";

// What the two chips of the sheet for something new offer (board IOSCompose, decisions 0229 and 0253).
// The picker takes the place of the text inside the sheet so the keyboard stays calm and nothing is clipped.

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

export interface AgentMenuSettings {
  readonly loading: boolean;
  readonly options: ComposeModelOptions;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  readonly onModel: (model: string | undefined) => void;
  readonly onEffort: (effort: string | undefined) => void;
}

export function AgentMenu({
  chosen,
  settings,
  onChoose,
  onDone,
}: {
  readonly chosen: ComposeAgent;
  /** Undefined when the chosen computer is offline or `No agent` is selected. */
  readonly settings: AgentMenuSettings | undefined;
  readonly onChoose: (agent: ComposeAgent) => void;
  readonly onDone: () => void;
}) {
  const showSettings = settings !== undefined && (settings.loading || settings.options.supported);
  const rows = settings ? settingsRows(settings) : [];
  return (
    <View testID="compose-agents">
      <View className="flex-row items-center justify-between px-[4px] pb-[8px]">
        <Text className="text-body text-fg-muted">Who does it</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Done"
          onPress={onDone}
          className="min-h-[44px] justify-center pl-[12px] active:opacity-60"
          testID="compose-agents-done"
        >
          <Text className="text-title font-semibold text-fg">Done</Text>
        </Pressable>
      </View>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Agent"
        className="flex-row flex-wrap gap-[6px]"
      >
        {COMPOSE_AGENTS.map(({ agent, name }) => {
          const on = agent === chosen;
          return (
            <Pressable
              key={agent}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => onChoose(agent)}
              className={`min-h-[60px] flex-1 basis-[30%] items-center justify-center gap-[5px] rounded-[16px] px-[6px] py-[8px] active:opacity-70 ${
                on ? "border border-line bg-fill-strong" : "bg-fill-regular"
              }`}
              testID={`compose-agent-${agent}`}
            >
              <AgentMark agent={agent === "shell" ? null : agent} size={20} />
              <Text
                numberOfLines={1}
                className={`text-caption text-fg ${on ? "font-semibold" : "font-normal"}`}
              >
                {name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {showSettings && rows.length > 0 && (
        <View className="mt-[10px]" testID="compose-agent-settings">
          <SettingsGroup onSheet>{rows}</SettingsGroup>
        </View>
      )}
    </View>
  );
}

function settingsRows({ loading, options, model, effort, onModel, onEffort }: AgentMenuSettings) {
  if (loading) {
    return [
      <SettingsRow
        key="model"
        testID="compose-model-loading"
        label="Model"
        control={<Skeleton className="h-3.5 w-[64px] rounded-full" />}
      />,
      <SettingsRow
        key="effort"
        testID="compose-effort-loading"
        label="Effort"
        control={<Skeleton className="h-3.5 w-[46px] rounded-full" />}
      />,
    ];
  }
  const modelOptions = [
    { value: COMPOSE_DEFAULT, label: "Default" },
    ...options.models.map(({ value, name }) => ({ value, label: name })),
  ];
  const effortOptions = [
    { value: COMPOSE_DEFAULT, label: "Default" },
    ...options.efforts.map(({ value, name }) => ({ value, label: name })),
  ];
  return [
    options.models.length > 0 && (
      <SettingsRow
        key="model"
        testID="compose-model"
        label="Model"
        menu={{
          title: "Model",
          testID: "compose-model-menu",
          options: modelOptions,
          value: model ?? COMPOSE_DEFAULT,
          onSelect: (value) => onModel(value === COMPOSE_DEFAULT ? undefined : value),
        }}
      />
    ),
    options.efforts.length > 0 && (
      <SettingsRow
        key="effort"
        testID="compose-effort"
        label="Effort"
        menu={{
          title: "Effort",
          testID: "compose-effort-menu",
          options: effortOptions,
          value: effort ?? COMPOSE_DEFAULT,
          onSelect: (value) => onEffort(value === COMPOSE_DEFAULT ? undefined : value),
        }}
      />
    ),
  ].filter(Boolean);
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
