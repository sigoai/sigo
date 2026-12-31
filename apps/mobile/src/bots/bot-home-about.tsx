// `About` of a Bot (IOSBotChat `about`, decision 0255): who it is, then its rules, what it remembers, its skills and
// what it does by itself. Its name and picture are changed on the computer.
import { botPurpose, countRules, type BotDocument, type BotSummary } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { routinesQueryOptions, routinesSummary } from "@sigo/routines/headless";
import { skillsListQueryOptions, skillsSummary } from "@sigo/skills/headless";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";

import { BotAvatar, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { BOT_HOME_TITLES, type BotHomeView } from "./use-bot-home.ts";

interface BotHomeAboutProps {
  readonly bot: BotSummary;
  readonly documents: readonly BotDocument[];
  readonly onOpen: (view: BotHomeView) => void;
}

/** About with what the computer of the Bot says about its skills and Routines. */
export function LiveBotAbout({
  target,
  online,
  ...props
}: BotHomeAboutProps & { readonly target: BotActionTarget; readonly online: boolean }) {
  const { environmentKey, rpc } = target;
  const { id } = props.bot;
  const skills = useQuery(skillsListQueryOptions(environmentKey, rpc, id, online));
  const routines = useQuery(routinesQueryOptions(environmentKey, rpc, id, online));
  return (
    <BotHomeAbout
      {...props}
      skills={skillsSummary(skills.data?.skills ?? [])}
      routines={routines.data && routinesSummary(routines.data.routines)}
    />
  );
}

export function BotHomeAbout({
  bot,
  documents,
  skills,
  routines,
  onOpen,
}: BotHomeAboutProps & {
  /** Undefined while they were not read. */
  readonly skills?: ReturnType<typeof skillsSummary>;
  readonly routines?: string | undefined;
}) {
  const { name, avatar } = bot;
  const purpose = botPurpose(documents);
  const waiting = skills?.waiting;
  const rows = [
    { page: "rules", about: "What you always want", value: countRules(documents) },
    { page: "memory", about: `What ${name} learned by itself`, value: bot.memoryNoteCount },
    {
      page: "skills",
      about: waiting ? `${waiting.name} waits for you to read it` : "What it can do step by step",
      value: skills?.inUse,
      waits: waiting !== undefined,
    },
    { page: "routines", about: routines ?? "What it does by itself" },
  ] as const;
  return (
    <View testID="bot-home-about" className="gap-6">
      <View className="items-center px-4 pt-2">
        <BotAvatar seed={avatar.seed} tone={avatar.tone} size="xl" />
        <Text
          accessibilityRole="header"
          className="mt-2.5 text-center text-headline font-semibold text-fg"
        >
          {name}
        </Text>
        <Pressable
          testID="bot-purpose"
          accessibilityRole="button"
          accessibilityHint="Opens Rules"
          onPress={() => onOpen({ page: "rules" })}
          className="min-h-[44px] justify-center"
        >
          <Text numberOfLines={3} className="text-center text-title text-fg-muted">
            {purpose ?? `Say what ${name} is for`}
          </Text>
        </Pressable>
      </View>
      <SettingsGroup onSheet>
        {rows.map(({ page, about, ...row }) => {
          const waits = "waits" in row && row.waits;
          const value = "value" in row ? row.value : undefined;
          return (
            <SettingsRow
              key={page}
              testID={`bot-about-${page}`}
              accessibilityRole="button"
              accessibilityLabel={[
                BOT_HOME_TITLES[page],
                value,
                about,
                waits ? "Needs you" : undefined,
              ]
                .filter((part) => part !== undefined)
                .join(", ")}
              label={BOT_HOME_TITLES[page]}
              sub={
                <Text className={waits ? "text-body text-fg" : "text-body text-fg-muted"}>
                  {about}
                </Text>
              }
              {...(value !== undefined && { value: String(value) })}
              trailingDot={waits}
              chevron
              onPress={() => onOpen({ page })}
            />
          );
        })}
      </SettingsGroup>
    </View>
  );
}
