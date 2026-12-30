import { elapsed } from "@sigo/conversations/client";
import { useElapsed } from "@sigo/conversations/headless";
// What goes on besides the text (IOSChat `plan` and `agents`): the agent's own plan and its work in the
// background, one line each in the bottom card, that opens to the items (decision 0251).
import { ChatWorkState, type ChatBackground, type ChatTasks } from "@sigo/daemon-protocol";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import Animated, { css, useReducedMotion } from "react-native-reanimated";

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
        <Group line="Plan" now={tasks.now} tasks={tasks}>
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
  tasks,
  children,
}: {
  readonly line: string;
  /** What is in progress, said in place of the name while the list is closed. */
  readonly now?: string;
  readonly tasks?: ChatTasks;
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  const [open, setOpen] = useState(false);
  const runs = now !== "" && !open;
  const name = runs ? now : line;
  const done = tasks?.tasks.filter((task) => task.state === ChatWorkState.DONE).length;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tasks ? `${name}, ${tasks.line}` : name}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((before) => !before)}
        className="min-h-[50px] flex-row items-center gap-[10px] py-[8px] pl-[18px] pr-[16px] active:opacity-70"
      >
        {runs && (
          <View className="w-[18px] items-center">
            <TurningRing />
          </View>
        )}
        <Text numberOfLines={1} className={`shrink text-callout text-fg ${strong}`}>
          {name}
        </Text>
        {tasks && (
          <Text className="ml-auto text-body tabular-nums text-fg-muted">
            {`${done} of ${tasks.tasks.length}`}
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
  const { strong } = useChatLook();
  const running = state === ChatWorkState.RUNNING;
  return (
    <View
      className={`min-h-[40px] flex-row items-center gap-[10px] py-[6px] ${inset ? "px-[18px]" : "shrink"}`}
    >
      <View className="w-[18px] items-center">
        {state === ChatWorkState.DONE ? (
          <View className="h-[16px] w-[16px] items-center justify-center rounded-full bg-fg-subtle">
            <Icon name="checkmark" size={11} color={colors.surfaceCard} />
          </View>
        ) : running ? (
          <TurningRing />
        ) : (
          state === ChatWorkState.UNSPECIFIED && <View className={RING} />
        )}
      </View>
      <Text className={`shrink text-callout ${running ? `text-fg ${strong}` : "text-fg-muted"}`}>
        {text}
      </Text>
      {running && since > 0 && <Since since={since} clock={clock} />}
      {state === ChatWorkState.FAILED && <Text className="text-body text-danger">Failed</Text>}
      {state === ChatWorkState.STOPPED && <Text className="text-body text-fg-muted">Stopped</Text>}
    </View>
  );
}

const RING = "h-[16px] w-[16px] rounded-full border-[1.5px] border-line-control";

const TURN = {
  animationName: css.keyframes({ to: { transform: [{ rotate: "360deg" }] } }),
  animationDuration: 1000,
  animationIterationCount: "infinite",
  animationTimingFunction: "linear",
} as const;

/** What is in progress: the dark quarter goes round, and stands still with reduced motion. */
function TurningRing() {
  const colors = useThemeColors();
  const still = useReducedMotion();
  return (
    <Animated.View style={still ? undefined : TURN}>
      <View className={RING} style={{ borderTopColor: colors.fg }} />
    </Animated.View>
  );
}

function Since({ since, clock }: { readonly since: number; readonly clock: number }) {
  return (
    <Text className="text-body tabular-nums text-fg-muted">
      {elapsed(useElapsed(since, clock))}
    </Text>
  );
}
