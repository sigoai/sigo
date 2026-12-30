// The lists behind `Model` and `Thinking`, in New Bot and on the Model page of a Bot (IOSBotNew and IOSBotChat boards,
// decision 0245).
import {
  keyLine,
  planLine,
  type ModelEntry,
  type ModelGroup,
  type ModelValueRow,
} from "@sigo/model-access/headless";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { AgentMark, Icon, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { ProviderMarkIcon } from "./add-provider/index.ts";
import { HomeSection, HomeText } from "./bot-home-parts.tsx";

/** What a press leads to while it cannot answer. */
export interface ModelFix {
  readonly label?: string | undefined;
  readonly onPress: () => void;
}

/** Each plan and key that is ready with its models under it, then one row for each that is not. */
export function ModelList({
  groups,
  computerLabel,
  onSelect,
  fixOf,
}: {
  readonly groups: readonly ModelGroup[];
  readonly computerLabel: string;
  readonly onSelect: (entry: ModelEntry) => void;
  readonly fixOf?: ((group: ModelGroup) => ModelFix | undefined) | undefined;
}) {
  const listed = groups.filter(({ ready, entries }) => ready && entries.length > 0);
  const rest = groups.filter((group) => !listed.includes(group));
  return (
    <>
      {listed.map(({ id, name, note, entries }) => (
        <HomeSection key={id} label={name} aside={note}>
          <View accessibilityRole="radiogroup" accessibilityLabel={name}>
            <SettingsGroup onSheet>
              {entries.map((entry) =>
                choiceRow({
                  id: `model-${entry.value}`,
                  name: entry.name,
                  line: entry.note,
                  on: entry.on,
                  onSelect: () => onSelect(entry),
                }),
              )}
            </SettingsGroup>
          </View>
        </HomeSection>
      ))}
      {rest.length > 0 && (
        <SettingsGroup onSheet>
          {rest.map((group) => {
            const { plan, credential, entries, ready, used } = group;
            const [entry] = entries;
            return choiceRow({
              id: plan ? `coding-plan-${plan.codingPlan}` : `credential-row-${credential.id}`,
              mark: <ModelMark group={group} />,
              name: group.name,
              line: (plan ? planLine(plan, computerLabel) : keyLine(credential)).text,
              bad: used && !ready,
              on: used,
              fix: fixOf?.(group),
              onSelect: () => {
                if (entry) onSelect(entry);
              },
            });
          })}
        </SettingsGroup>
      )}
    </>
  );
}

export function ThinkingList({
  thinking,
  onSelect,
}: {
  readonly thinking: ModelValueRow;
  readonly onSelect: (effort: string) => void;
}) {
  return (
    <View className="gap-3" testID="thinking-list">
      <View accessibilityRole="radiogroup" accessibilityLabel="Thinking">
        <SettingsGroup onSheet>
          {thinking.choices.map(({ value, name, description }) =>
            choiceRow({
              id: `thinking-${value}`,
              name,
              line: description || undefined,
              on: value === thinking.value,
              onSelect: () => onSelect(value),
            }),
          )}
        </SettingsGroup>
      </View>
      <HomeText>More thinking takes longer and uses more of your plan.</HomeText>
    </View>
  );
}

export function ModelMark({
  group: { plan, credential },
}: {
  readonly group: Pick<ModelGroup, "plan" | "credential">;
}) {
  if (plan) return <AgentMark agent={plan.codingPlan} />;
  return (
    <View className="w-6 items-center">
      {credential && <ProviderMarkIcon markId={credential.provider} size={20} />}
    </View>
  );
}

/** A `SettingsRow` and no component of its own, so the group knows which row is its last. */
export function choiceRow({
  id,
  mark,
  name,
  line,
  bad = false,
  disabled = false,
  on,
  fix,
  onSelect,
}: {
  readonly id: string;
  readonly mark?: ReactNode;
  readonly name: string;
  readonly line?: string | undefined;
  readonly bad?: boolean;
  readonly disabled?: boolean;
  readonly on: boolean;
  readonly fix?: ModelFix | undefined;
  readonly onSelect: () => void;
}) {
  return (
    <SettingsRow
      key={id}
      testID={id}
      accessibilityRole={fix ? "button" : "radio"}
      accessibilityLabel={[name, line, fix?.label].filter(Boolean).join(". ")}
      accessibilityState={fix ? { selected: on } : { checked: on }}
      {...(mark !== undefined && { leading: mark })}
      label={
        <ChoiceName on={on} disabled={disabled}>
          {name}
        </ChoiceName>
      }
      {...(line !== undefined && {
        sub: <Text className={`text-body ${bad ? "text-danger" : "text-fg-muted"}`}>{line}</Text>,
      })}
      control={<ChoiceSign on={on} fix={fix?.label} />}
      {...(!disabled && {
        onPress: () => {
          if (fix) fix.onPress();
          else onSelect();
        },
      })}
    />
  );
}

function ChoiceName({
  on,
  disabled,
  children,
}: {
  readonly on: boolean;
  readonly disabled: boolean;
  readonly children: string;
}) {
  const { strong } = useChatLook();
  return (
    <Text
      numberOfLines={1}
      className={`shrink text-title ${disabled ? "text-fg-muted" : "text-fg"} ${on ? strong : ""}`}
    >
      {children}
    </Text>
  );
}

/** What a press leads to while it cannot answer, else the check of the one in use. */
function ChoiceSign({ on, fix }: { readonly on: boolean; readonly fix: string | undefined }) {
  const colors = useThemeColors();
  if (fix !== undefined)
    return (
      <View className="min-h-[36px] justify-center rounded-full bg-fill-strong px-3.5">
        <Text className="text-body font-semibold text-fg">{fix}</Text>
      </View>
    );
  return on ? <Icon accessible={false} name="checkmark" size={20} color={colors.accent} /> : null;
}
