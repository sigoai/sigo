import { elapsed } from "@sigo/conversations/client";
import { useElapsed } from "@sigo/conversations/headless";
// What goes on besides the text (IOSChat `plan` and `agents`): the agent's own list of tasks and its work in the
// background, one line each in the bottom card, that opens to the items.
import { ChatWorkState, type ChatBackground, type ChatTasks } from "@sigo/daemon-protocol";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Opens, type ChatOpening } from "./ChatSteps.tsx";
import { useChatLook } from "./useChatLook.ts";

export function ChatWork({
  tasks,
  background,
  clock,
  ...opening
}: ChatOpening & {
  readonly tasks: ChatTasks | undefined;
  readonly background: ChatBackground | undefined;
  readonly clock: number;
}) {
  return (
    <View accessibilityLabel="Working" testID="chat-work">
      {tasks && (
        <Group line={tasks.line} now={tasks.now}>
          {tasks.tasks.map(({ id, text, state, since }) => (
            <Item key={id} text={text} state={state} since={since} clock={clock} />
          ))}
        </Group>
      )}
      {tasks && background && <View className="mx-[18px] h-[0.5px] bg-line-hair" />}
      {background && (
        <Group line={background.line}>
          {background.items.map((item) => (
            <View key={item.id} className="px-[18px]">
              <Opens
                id={item.id}
                version={item}
                opens
                label={item.text}
                className="min-h-[44px] flex-row items-center"
                {...opening}
              >
                {() => (
                  <Item
                    text={item.text}
                    state={item.state}
                    since={item.since}
                    clock={clock}
                    inset={false}
                  />
                )}
              </Opens>
            </View>
          ))}
        </Group>
      )}
    </View>
  );
}

function Group({
  line,
  now = "",
  children,
}: {
  readonly line: string;
  readonly now?: string;
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[line, now].filter(Boolean).join(", ")}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((before) => !before)}
        className="min-h-[50px] flex-row items-center gap-[10px] py-[8px] pl-[18px] pr-[16px] active:opacity-70"
      >
        <Text className={`text-callout text-fg ${strong}`}>{line}</Text>
        {now !== "" && !open && (
          <Text numberOfLines={1} className="shrink text-callout text-fg-muted">
            {now}
          </Text>
        )}
        <Icon
          accessible={false}
          name={open ? "chevron-down" : "chevron-forward"}
          size={12}
          color={colors.fgSubtle}
        />
      </Pressable>
      {open && (
        <ScrollView
          className="max-h-[272px] grow-0"
          contentContainerClassName="pb-[8px]"
          keyboardShouldPersistTaps="always"
          alwaysBounceVertical={false}
        >
          {children}
        </ScrollView>
      )}
    </View>
  );
}

function Item({
  text,
  state,
  since,
  clock,
  inset = true,
}: {
  readonly text: string;
  readonly state: ChatWorkState;
  readonly since: number;
  readonly clock: number;
  readonly inset?: boolean;
}) {
  const colors = useThemeColors();
  const running = state === ChatWorkState.RUNNING;
  return (
    <View
      className={`min-h-[40px] flex-row items-center gap-[10px] py-[6px] ${inset ? "px-[18px]" : "shrink"}`}
    >
      <View className="w-[18px] items-center">
        {state === ChatWorkState.DONE ? (
          <Icon name="checkmark" size={16} color={colors.fgMuted} />
        ) : running ? (
          <View className="h-[8px] w-[8px] rounded-full bg-fg" />
        ) : (
          state === ChatWorkState.UNSPECIFIED && (
            <View className="h-[8px] w-[8px] rounded-full border-[1.5px] border-line-control" />
          )
        )}
      </View>
      <Text className={`shrink text-callout ${running ? "text-fg" : "text-fg-muted"}`}>{text}</Text>
      {running && since > 0 && <Since since={since} clock={clock} />}
      {state === ChatWorkState.FAILED && <Text className="text-body text-danger">Failed</Text>}
      {state === ChatWorkState.STOPPED && <Text className="text-body text-fg-muted">Stopped</Text>}
    </View>
  );
}

function Since({ since, clock }: { readonly since: number; readonly clock: number }) {
  return (
    <Text className="text-body tabular-nums text-fg-muted">
      {elapsed(useElapsed(since, clock))}
    </Text>
  );
}
