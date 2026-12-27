// One connection: what it is, then what this Bot may do with it (board IOSConnectors `manage*`, `notSaved`).
import {
  atStart,
  CONNECTION_STATE_COPY,
  connectionStateOf,
  formatGrantLevelLabel,
  grantLevelsOf,
  type BotConnectionRow,
  type ConnectionGrantLevel,
} from "@sigo/connectors/headless";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Button, Icon } from "../../ui/index.ts";
import {
  Group,
  Help,
  PageActions,
  ROW_LINE,
  SheetPage,
  type ConnectorsPlace,
} from "./sheet-parts.tsx";
import type { UnsavedChange } from "./use-connectors-flow.ts";

export type OnLevel = Exclude<ConnectionGrantLevel, "off">;

const LEVEL_HELP: Readonly<Record<OnLevel, string>> = {
  write: "Also makes changes. Asks you before it sends or deletes.",
  read: "Looks things up. Can’t change anything.",
};

export interface ConnectionPageProps {
  readonly place: ConnectorsPlace;
  readonly row: BotConnectionRow;
  readonly level: OnLevel;
  /** The last change was not kept, or nobody knows. */
  readonly notSaved?: UnsavedChange | undefined;
  readonly turningOff?: boolean | undefined;
  readonly onChangeLevel: (level: OnLevel) => void;
  readonly onTurnOff: () => void;
  readonly onReconnect: () => void;
  readonly onReview: () => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
}

export function ConnectionPage({
  place: { botName, computerName },
  row,
  level,
  notSaved,
  turningOff = false,
  onChangeLevel,
  onTurnOff,
  onReconnect,
  onReview,
  onBack,
  onClose,
}: ConnectionPageProps) {
  const colors = useThemeColors();
  const added = row.connection.kind === "owner_added";
  const state = connectionStateOf(row);
  const { label, fix } = CONNECTION_STATE_COPY[state];
  const fixes = fix === "Review" || row.entry || row.connection.serverUrl ? fix : undefined;
  const facts = [
    // The account of an added server is its address.
    { label: added ? "Address" : "Account", text: row.account },
    { label: "Status", text: label },
  ].filter(({ text }) => text !== "");
  // The widest first. `off` is `Turn off`, which stands apart.
  const levels = grantLevelsOf(row.connection.kind)
    .filter((option) => option !== "off")
    .toReversed();
  return (
    <SheetPage title={row.name} onBack={onBack} onClose={onClose}>
      <Group>
        {facts.map((fact, index) => (
          <View
            key={fact.label}
            accessible
            className={`min-h-[52px] flex-row items-center gap-4 px-[18px] ${index < facts.length - 1 ? ROW_LINE : ""}`}
          >
            <Text className="text-title text-fg-muted">{fact.label}</Text>
            <Text
              className={`min-w-0 flex-1 text-right text-title ${fact.label === "Status" && state === "expired" ? "text-danger" : "text-fg"}`}
            >
              {fact.text}
            </Text>
          </View>
        ))}
      </Group>
      <Group label={`What ${botName} can do there`} role="radiogroup">
        {levels.map((option, index) => {
          const chosen = option === level;
          return (
            <Pressable
              key={option}
              testID={`connector-level-${option}`}
              accessibilityRole="radio"
              accessibilityLabel={`${formatGrantLevelLabel(option)}. ${LEVEL_HELP[option]}`}
              accessibilityState={{ checked: chosen, disabled: turningOff }}
              disabled={turningOff}
              onPress={() => {
                if (!chosen) onChangeLevel(option);
              }}
              className={`min-h-[66px] flex-row items-center gap-3 px-[18px] py-3 active:opacity-70 ${index < levels.length - 1 ? ROW_LINE : ""}`}
            >
              <View className="min-w-0 flex-1 gap-px">
                <Text className={`text-title text-fg ${chosen ? "font-semibold" : ""}`}>
                  {formatGrantLevelLabel(option)}
                </Text>
                <Text className="text-body text-fg-muted">{LEVEL_HELP[option]}</Text>
              </View>
              <View className="w-[18px]">
                {chosen && (
                  <Icon accessible={false} name="checkmark" size={18} color={colors.accent} />
                )}
              </View>
            </Pressable>
          );
        })}
      </Group>
      {notSaved && (
        <Help trouble={notSaved.unsure ? "Not confirmed." : "Not saved."}>
          {`${atStart(computerName)} did not reply${notSaved.unsure ? `, so the change may have been saved. Before it, ${botName} could` : `. ${botName} can still`} ${level === "write" ? "read and write" : "only read"}.`}
        </Help>
      )}
      <PageActions>
        {fixes && (
          <Button
            full
            variant="primary"
            testID="connector-fix"
            onPress={fixes === "Review" ? onReview : onReconnect}
          >
            {fixes}
          </Button>
        )}
        <Button
          full
          variant="secondary"
          loading={turningOff}
          testID="connector-turn-off"
          onPress={onTurnOff}
        >
          Turn off
        </Button>
      </PageActions>
      <Help centered>
        {state === "connected"
          ? `Only for ${botName}. You can turn it on again without signing in.`
          : `Only ${botName} stops using it.`}
      </Help>
    </SheetPage>
  );
}
