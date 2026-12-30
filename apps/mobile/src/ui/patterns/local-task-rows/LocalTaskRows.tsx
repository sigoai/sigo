import type { LocalTaskRow } from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { AgentMark } from "../../primitives/agent-mark/AgentMark.tsx";
import { StateMark } from "../../primitives/state-mark/StateMark.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";

/** More would push the words of the Bot off the screen. */
const SHOWN = 5;

/**
 * The Tasks that a Bot gave out, in the text of its conversation (BotBlocks board, decision 0225): whoever works is one
 * row, a mark, a name, one plain sentence about now, and the sign of the Agents list. A press opens the Task.
 */
export function LocalTaskRows({
  tasks,
  onOpen,
}: {
  readonly tasks: readonly LocalTaskRow[];
  readonly onOpen: (taskId: string) => void;
}) {
  const { radius, strong } = useChatLook();
  const [all, setAll] = useState(false);
  const shown = all ? tasks : tasks.slice(0, SHOWN);
  return (
    <View
      accessibilityLabel="Tasks"
      testID="bot-task-rows"
      className={`overflow-hidden bg-surface-card-plain ${radius}`}
    >
      {shown.map(({ id, title, line, sign, agent }, index) => (
        <Pressable
          key={id}
          testID={`bot-task-row-${id}`}
          accessibilityRole="button"
          accessibilityLabel={line ? `${title}. ${line}` : title}
          onPress={() => onOpen(id)}
          className={`min-h-[66px] flex-row items-center gap-[14px] py-2 pl-4 pr-[18px] active:bg-fill-faint ${index > 0 ? "border-t-[0.5px] border-line-hair" : ""}`}
        >
          <TaskMark agent={agent} />
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className={`text-title text-fg ${strong}`}>
              {title}
            </Text>
            {line && <TaskLine line={line} sign={sign} />}
          </View>
          {sign && <StateMark state={sign} />}
        </Pressable>
      ))}
      {shown.length < tasks.length && (
        <Pressable
          testID="bot-task-rows-all"
          accessibilityRole="button"
          onPress={() => setAll(true)}
          className="min-h-[48px] justify-center border-t-[0.5px] border-line-hair px-[18px] active:bg-fill-faint"
        >
          <Text className="text-callout text-fg-muted">{`Show all ${tasks.length}`}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Whoever has it, or an empty ring while nobody does. */
export function TaskMark({ agent }: { readonly agent: LocalTaskRow["agent"] }) {
  return agent ? (
    <AgentMark agent={agent} />
  ) : (
    <View accessible={false} className="w-6 items-center">
      <View className="size-[14px] rounded-full border-[1.5px] border-line-control" />
    </View>
  );
}

export function TaskLine({
  line,
  sign,
}: {
  readonly line: string;
  readonly sign: LocalTaskRow["sign"];
}) {
  return (
    <Text
      numberOfLines={1}
      className={`text-body ${sign === "needs" ? "text-fg" : "text-fg-muted"}`}
    >
      {line}
    </Text>
  );
}
