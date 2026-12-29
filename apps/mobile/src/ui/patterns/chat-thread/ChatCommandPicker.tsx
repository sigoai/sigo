// The agent's commands and skills above the message field (IOSChat, `commands` to `codexSkills`, decision 0204): groups
// after `/` alone, one ranked list once something is typed, or one line when there is no list. A tap takes a row.
// Presentation only: `useChatCommands` finds them.
import { agentCommandSource, type AgentCommandGroup } from "@sigo/commands/agent";
import type { ChatCommand } from "@sigo/daemon-protocol";
import { useEffect, useRef } from "react";
import { FlatList, Pressable, Text, View } from "react-native";

import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import { useFloatingCard } from "./ChatBottomCard.tsx";
import type { ChatCommandPicks } from "./useChatCommands.ts";
import { useChatLook } from "./useChatLook.ts";

/** About five rows, and about two where there is little room, such as on a phone on its side. */
const MOST_HEIGHT = 320;
const LEAST_HEIGHT = 112;
/** Rows drawn at once; the rest follow as the list is scrolled. */
const FIRST_ROWS = 8;

const KEEP_ROWS_IN_SIGHT = { minIndexForVisible: 0 } as const;

type Line =
  | { readonly kind: "head"; readonly name: string; readonly first: boolean }
  | { readonly kind: "command"; readonly command: ChatCommand; readonly first: boolean };

function linesOf(groups: readonly AgentCommandGroup<ChatCommand>[]): readonly Line[] {
  return groups.flatMap(({ name, commands }, at): readonly Line[] => [
    ...(name === undefined ? [] : [{ kind: "head", name, first: at === 0 } as const]),
    ...commands.map((command, row) => ({ kind: "command", command, first: row === 0 }) as const),
  ]);
}

export function ChatCommandPicker({
  menu,
  room,
}: {
  readonly menu: ChatCommandPicks;
  /** The height that there is for it. */
  readonly room: number;
}) {
  const { label, typed, groups, status, onTake } = menu;
  const { radius } = useChatLook();
  const { edge, shadow } = useFloatingCard();
  const list = useRef<FlatList<Line>>(null);
  // The best match is at the top.
  useEffect(() => list.current?.scrollToOffset({ offset: 0, animated: false }), [typed]);
  return (
    <View
      testID="chat-commands"
      className={`overflow-hidden bg-surface-card ${radius} ${edge}`}
      style={shadow}
    >
      {status ? (
        <StatusLine {...status} />
      ) : (
        <FlatList
          ref={list}
          data={linesOf(groups)}
          accessibilityRole="list"
          accessibilityLabel={label}
          style={{ maxHeight: Math.max(LEAST_HEIGHT, Math.min(MOST_HEIGHT, room)) }}
          keyboardShouldPersistTaps="always"
          // A newer list can come in while this one is read or scrolled: the rows in sight stay where they are.
          maintainVisibleContentPosition={KEEP_ROWS_IN_SIGHT}
          initialNumToRender={FIRST_ROWS}
          keyExtractor={(line) => (line.kind === "head" ? line.name : line.command.name)}
          renderItem={({ item }) =>
            item.kind === "head" ? (
              <GroupName name={item.name} first={item.first} />
            ) : (
              <CommandRow command={item.command} first={item.first} onTake={onTake} />
            )
          }
        />
      )}
    </View>
  );
}

function StatusLine({ text, busy, retry }: NonNullable<ChatCommandPicks["status"]>) {
  const { strong, commandRetry } = useChatLook();
  return (
    <View className="min-h-[56px] flex-row items-center gap-[12px] py-[10px] pl-[18px] pr-[12px]">
      <View accessibilityLiveRegion="polite" className="min-w-0 flex-1">
        {busy ? (
          <WorkingText>{text}</WorkingText>
        ) : (
          <Text className="text-body text-fg-muted">{text}</Text>
        )}
      </View>
      {retry && (
        <Pressable
          accessibilityRole="button"
          onPress={retry}
          className={`justify-center rounded-full bg-fill-regular px-[18px] active:opacity-70 ${commandRetry}`}
        >
          <Text className={`text-body text-fg ${strong}`}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}

function GroupName({ name, first }: { readonly name: string; readonly first: boolean }) {
  const { strong } = useChatLook();
  return (
    <View
      className={`min-h-[34px] px-[18px] pb-[4px] pt-[12px] ${first ? "" : "border-t-[0.5px] border-line-hair"}`}
    >
      <Text accessibilityRole="header" className={`text-label text-fg-muted ${strong}`}>
        {name}
      </Text>
    </View>
  );
}

function CommandRow({
  command,
  first,
  onTake,
}: {
  readonly command: ChatCommand;
  readonly first: boolean;
  readonly onTake: (command: ChatCommand) => void;
}) {
  const { name, hint, description } = command;
  const source = agentCommandSource(command);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, source, description].filter(Boolean).join(", ")}
      onPress={() => onTake(command)}
      className={`min-h-[56px] justify-center gap-[1px] px-[18px] py-[4px] active:bg-fill-selected ${first ? "" : "border-t-[0.5px] border-line-hair"}`}
    >
      <View className="flex-row items-center gap-[8px]">
        <Text numberOfLines={1} className="shrink font-mono text-body leading-[21px] text-fg">
          {name}
          {hint !== "" && <Text className="text-fg-muted">{` ${hint}`}</Text>}
        </Text>
        {source !== "" && <Text className="text-label text-fg-muted">{source}</Text>}
      </View>
      {description !== "" && (
        <Text numberOfLines={1} className="text-label text-fg-muted">
          {description}
        </Text>
      )}
    </Pressable>
  );
}
