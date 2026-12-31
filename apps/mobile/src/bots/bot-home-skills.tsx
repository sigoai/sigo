// The skills of a Bot on the phone (IOSBotChat `skills`, decision 0255): to read, and to see which are off. Adding and
// changing one needs the computer.
import type { BotActionTarget } from "@sigo/bots/headless";
import { parseSkillMarkdown, type SkillSummary } from "@sigo/skills/contract";
import {
  skillDetailQueryOptions,
  skillNeedsReview,
  skillsInOrder,
  skillsListQueryOptions,
} from "@sigo/skills/headless";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";

import { Button, SettingsGroup, SettingsRow } from "../ui/index.ts";
import { ChatMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";
import { HomeText } from "./bot-home-parts.tsx";

interface SkillsReach {
  readonly target: BotActionTarget;
  readonly botId: string;
  readonly online: boolean;
}

export function BotSkillsPage({
  target,
  botId,
  online,
  onOpen,
}: SkillsReach & { readonly onOpen: (slug: string) => void }) {
  const { environmentKey, rpc } = target;
  const list = useQuery(skillsListQueryOptions(environmentKey, rpc, botId, online));
  if (!list.data)
    return (
      <NotRead what="skills" online={online} failed={list.isError} onRetry={() => list.refetch()} />
    );
  return <BotSkillList skills={list.data.skills} onOpen={onOpen} />;
}

export function BotSkillList({
  skills,
  onOpen,
}: {
  readonly skills: readonly SkillSummary[];
  readonly onOpen: (slug: string) => void;
}) {
  return (
    <View testID="bot-skills" className="gap-3">
      {skills.length > 0 && (
        <SettingsGroup onSheet>
          {skillsInOrder(skills).map((skill) => {
            const waits = skillNeedsReview(skill);
            return (
              <SettingsRow
                key={skill.id}
                testID={`bot-skill-${skill.slug}`}
                accessibilityRole="button"
                label={skill.name}
                sub={
                  <Text className="text-body text-fg-muted" numberOfLines={2}>
                    {waits ? "Not used until you read it on your computer" : skill.description}
                  </Text>
                }
                {...(!waits && !skill.enabledForBot && { value: "Off" })}
                trailingDot={waits}
                chevron
                onPress={() => onOpen(skill.slug)}
              />
            );
          })}
        </SettingsGroup>
      )}
      <HomeText>To add or change one, use your computer.</HomeText>
    </View>
  );
}

export function BotSkillPage({
  target,
  botId,
  online,
  slug,
}: SkillsReach & { readonly slug: string }) {
  const { environmentKey, rpc } = target;
  const detail = useQuery({
    ...skillDetailQueryOptions(environmentKey, rpc, botId, slug),
    enabled: online,
  });
  const skill = detail.data?.skill;
  if (!skill)
    return (
      <NotRead
        what="skill"
        online={online}
        failed={detail.isError}
        onRetry={() => detail.refetch()}
      />
    );
  return (
    <View testID="bot-skill" className="gap-4">
      <View className="gap-1 px-1">
        <Text accessibilityRole="header" className="text-headline font-semibold text-fg">
          {skill.name}
        </Text>
        <Text className="text-title text-fg-muted">{skill.description}</Text>
      </View>
      <ChatMarkdown text={parseSkillMarkdown(skill.skillMarkdown).body} onSheet />
    </View>
  );
}

function NotRead({
  what,
  online,
  failed,
  onRetry,
}: {
  readonly what: "skill" | "skills";
  readonly online: boolean;
  readonly failed: boolean;
  readonly onRetry: () => unknown;
}) {
  if (!online) return <HomeText>Computer offline</HomeText>;
  if (!failed) return <HomeText>{"Loading\u2026"}</HomeText>;
  return (
    <View className="items-start gap-3">
      <HomeText>{`Could not read the ${what}.`}</HomeText>
      <Button variant="secondary" onPress={() => void onRetry()}>
        Try again
      </Button>
    </View>
  );
}
