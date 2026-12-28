// `Tasks` of a Bot (IOSBotChat `tasks|tasksEmpty`, decision 0225): what goes on now, what nobody started and what is done.
// The rows are the ones of the conversation.
import type { LocalTaskHome, LocalTaskRow } from "@sigo/bots/contract";
import type { UnreadTasks } from "@sigo/bots/headless";
import { useState } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon, SettingsGroup, SettingsRow, StateMark } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { TaskLine, TaskMark } from "../ui/patterns/local-task-rows/LocalTaskRows.tsx";
import { HomeSection, HomeText } from "./bot-home-parts.tsx";

/** Done Tasks shown before `Show all`. */
const RECENT_DONE = 3;

export function BotHomeTasks({
  botName,
  home: { now, notStarted, done },
  unread,
  onOpen,
  onWrite,
}: {
  readonly botName: string;
  readonly home: LocalTaskHome;
  /** Why there is nothing to show, while the Tasks were not read. */
  readonly unread: UnreadTasks | undefined;
  readonly onOpen: (taskId: string) => void;
  readonly onWrite: () => void;
}) {
  const [allDone, setAllDone] = useState(false);

  if (unread)
    return (
      <View className="gap-4" accessibilityLiveRegion="polite">
        <HomeText>{unread.text}</HomeText>
        {unread.onRetry && (
          <Button full variant="secondary" testID="bot-tasks-retry" onPress={unread.onRetry}>
            Try again
          </Button>
        )}
      </View>
    );
  if (now.length + notStarted.length + done.length === 0)
    return (
      <View className="gap-6">
        <HomeText>
          {`No Tasks yet. Tell ${botName} what to do, and each thing it takes on shows up here.`}
        </HomeText>
        <Button full variant="secondary" testID="bot-tasks-write" onPress={onWrite}>
          {`Write to ${botName}`}
        </Button>
      </View>
    );

  const shownDone = allDone ? done : done.slice(0, RECENT_DONE);
  return (
    <View className="gap-5">
      {now.length > 0 && <Tasks tasks={now} onOpen={onOpen} />}
      {notStarted.length > 0 && (
        <HomeSection label="Not started">
          <Tasks tasks={notStarted} onOpen={onOpen} />
        </HomeSection>
      )}
      {done.length > 0 && (
        <HomeSection label="Done">
          <Tasks
            tasks={shownDone}
            done
            onOpen={onOpen}
            {...(shownDone.length < done.length && {
              all: { count: done.length, onShow: () => setAllDone(true) },
            })}
          />
        </HomeSection>
      )}
    </View>
  );
}

function Tasks({
  tasks,
  done = false,
  all,
  onOpen,
}: {
  readonly tasks: readonly LocalTaskRow[];
  readonly done?: boolean;
  readonly all?: { readonly count: number; readonly onShow: () => void };
  readonly onOpen: (taskId: string) => void;
}) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  return (
    <SettingsGroup onSheet>
      {tasks.map(({ id, title, line, sign, agent }) => (
        <SettingsRow
          key={id}
          testID={`bot-home-task-${id}`}
          accessibilityRole="button"
          accessibilityLabel={line ? `${title}. ${line}` : title}
          leading={
            done ? (
              <Icon accessible={false} name="checkmark" size={20} color={colors.statusDone} />
            ) : (
              <TaskMark agent={agent} />
            )
          }
          label={
            <Text
              numberOfLines={1}
              className={`shrink text-title ${done ? "text-fg-muted" : `text-fg ${strong}`}`}
            >
              {title}
            </Text>
          }
          {...(line && { sub: <TaskLine line={line} sign={sign} /> })}
          {...(sign && { control: <StateMark state={sign} /> })}
          onPress={() => onOpen(id)}
        />
      ))}
      {all && (
        <SettingsRow
          testID="bot-tasks-show-all"
          accessibilityRole="button"
          label={<Text className="text-title text-fg-muted">{`Show all ${all.count}`}</Text>}
          chevron
          onPress={all.onShow}
        />
      )}
    </SettingsGroup>
  );
}
