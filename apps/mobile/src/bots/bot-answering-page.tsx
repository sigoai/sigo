// `Asks you` in the settings of a Bot (IOSBotChat `asks|limits`, decisions 0208 and 0220): when the Bot comes to its
// owner, what it asks in any case, and behind the last row what Sigo makes sure of and what it cannot.
import {
  ANSWERING_TITLE,
  answeringLevels,
  answeringSentence,
  guardrailName,
  sigoGuarantees,
  type BotAutonomyLevel,
  type BotGuardrailRule,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { HomeProblem, HomeSection, HomeText } from "./bot-home-parts.tsx";
import { BOT_HOME_TITLES } from "./use-bot-home.ts";

export function BotAnsweringPage({
  botName,
  level,
  guardrails,
  onChangeLevel,
  onChangeGuardrails,
  onOpenLimits,
}: {
  readonly botName: string;
  readonly level: BotAutonomyLevel;
  readonly guardrails: readonly BotGuardrailRule[];
  readonly onChangeLevel: (level: BotAutonomyLevel) => Promise<void>;
  readonly onChangeGuardrails: (guardrails: BotGuardrailRule[]) => Promise<void>;
  readonly onOpenLimits: () => void;
}) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  /** The level that is being saved. */
  const [saving, setSaving] = useState<BotAutonomyLevel>();
  const [failed, setFailed] = useState(false);
  const shown = saving ?? level;
  const always = guardrails.filter((rule) => rule.enabled);
  // An older version of this app could turn one off.
  const never = guardrails.filter((rule) => !rule.enabled);

  async function change(save: () => Promise<void>) {
    setFailed(false);
    try {
      await save();
    } catch {
      setFailed(true);
    }
  }

  async function choose(next: BotAutonomyLevel) {
    setSaving(next);
    await change(() => onChangeLevel(next));
    setSaving(undefined);
  }

  return (
    <View testID="bot-asks-page" className="gap-5">
      <HomeText>{answeringSentence(botName, shown)}</HomeText>
      <View accessibilityRole="radiogroup" accessibilityLabel={ANSWERING_TITLE} className="gap-2">
        <SettingsGroup onSheet>
          {answeringLevels(botName).map(({ id, label, about }) => {
            const checked = id === shown;
            return (
              <SettingsRow
                key={id}
                testID={`bot-answering-${id}`}
                accessibilityRole="radio"
                accessibilityLabel={`${label}. ${about}`}
                accessibilityState={{ checked, disabled: saving !== undefined }}
                label={<Text className={`text-title text-fg ${strong}`}>{label}</Text>}
                sub={<Text className="text-body text-fg-muted">{about}</Text>}
                {...(checked && {
                  control: (
                    <Icon accessible={false} name="checkmark" size={20} color={colors.accent} />
                  ),
                })}
                onPress={() => {
                  if (!checked && saving === undefined) void choose(id);
                }}
              />
            );
          })}
        </SettingsGroup>
        {failed && (
          <HomeProblem>Not changed. Check the connection to this Bot and try again.</HomeProblem>
        )}
      </View>
      {always.length > 0 && (
        <HomeSection label="Always asks you about">
          <SettingsGroup onSheet>
            {always.map((rule) => (
              <SettingsRow key={rule.id} label={guardrailName(rule.label)} />
            ))}
          </SettingsGroup>
        </HomeSection>
      )}
      {never.length > 0 && (
        <HomeSection label="Does not ask you about">
          <SettingsGroup onSheet>
            {never.map(({ id, label }) => (
              <SettingsRow
                key={id}
                testID={`bot-guardrail-on-${id}`}
                accessibilityRole="button"
                accessibilityLabel={`Ask me about: ${guardrailName(label)}`}
                label={guardrailName(label)}
                value="Ask me"
                onPress={() =>
                  void change(() =>
                    onChangeGuardrails(
                      guardrails.map((rule) =>
                        rule.id === id ? { ...rule, enabled: true } : rule,
                      ),
                    ),
                  )
                }
              />
            ))}
          </SettingsGroup>
        </HomeSection>
      )}
      <SettingsGroup onSheet>
        <SettingsRow
          testID="bot-guarantees-row"
          accessibilityRole="button"
          label={BOT_HOME_TITLES.limits}
          chevron
          onPress={onOpenLimits}
        />
      </SettingsGroup>
    </View>
  );
}

/** What holds at both levels, and what does not. */
export function BotLimitsPage({ botName }: { readonly botName: string }) {
  return (
    <View testID="bot-limits-page" className="gap-5 px-1">
      {sigoGuarantees(botName).map(({ title, lines }) => (
        <View key={title ?? "sure"} className="gap-2.5">
          {title !== undefined && (
            <Text accessibilityRole="header" className="text-body font-semibold text-fg-muted">
              {title}
            </Text>
          )}
          {lines.map((line) => (
            <View key={line} className="flex-row gap-3">
              <View accessible={false} className="mt-[9px] size-[5px] rounded-full bg-fg-subtle" />
              <Text className="min-w-0 flex-1 text-title text-fg">{line}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}
