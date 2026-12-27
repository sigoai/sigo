import { type Accessor, type JSX, signal, Text, View } from "nsh";

import { CapsuleButton, Icon, Scroll } from "../ui/index.ts";
import type { ChatModel } from "./chat-model.ts";
import { steady } from "./chat-session.ts";
import { type ChatWorkItem, WORK } from "./chat-state.ts";
import { elapsed } from "./chat-words.ts";
import type { OpenChatFile } from "./ChatLines.tsx";
import { ChatChevron, ChatDetailBody } from "./ChatStep.tsx";

const ROW =
  "flex-row items-center gap-2 rounded-(--radius-row) text-(--text-body) text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default";

/**
 * What goes on beside the text (`ChatThread`, `plan` and `agents`): the steps of this turn, and
 * work in the background. One line each, and one of them shows its list.
 */
export function ChatSide(props: { readonly chat: ChatModel; readonly onOpenFile: OpenChatFile }) {
  const { chat } = props;
  const open = signal<"tasks" | "background" | null>(null);
  const toggle = (group: "tasks" | "background") =>
    open.update((now) => (now === group ? null : group));
  const tasks = steady(() => chat.status()?.tasks ?? null);
  const background = steady(() => chat.status()?.background ?? null);
  return (
    <View testID="chat-side" role="region" accessibilityLabel="Working" class="px-2 py-1">
      <If when={tasks()}>
        {(shown) => (
          <SideGroup
            testID="chat-tasks"
            line={shown().line}
            now={shown().now}
            open={open() === "tasks"}
            onToggle={() => toggle("tasks")}
          >
            <Each of={shown().tasks} key={(task) => task.id}>
              {(task) => (
                <View class="min-h-[28px] flex-row items-center gap-2 pr-2.5">
                  <SideWords item={task} now={chat.now} />
                </View>
              )}
            </Each>
          </SideGroup>
        )}
      </If>
      <If when={background()}>
        {(shown) => (
          <SideGroup
            testID="chat-background"
            line={shown().line}
            now=""
            open={open() === "background"}
            onToggle={() => toggle("background")}
          >
            <Each of={shown().items} key={(item) => item.id}>
              {(item) => <BackgroundItem {...props} item={item} />}
            </Each>
          </SideGroup>
        )}
      </If>
    </View>
  );
}

function BackgroundItem(props: {
  readonly chat: ChatModel;
  readonly item: Accessor<ChatWorkItem>;
  readonly onOpenFile: OpenChatFile;
}) {
  const { details, now } = props.chat;
  const isOpen = () => details.isOpen(props.item().id);
  return (
    <View>
      <View
        testID={`chat-background-${props.item().id}`}
        role="button"
        accessibilityState={{ expanded: isOpen() }}
        class={`${ROW} min-h-[28px] pr-2.5`}
        onPress={() => details.toggle(props.item().id)}
      >
        <SideWords item={props.item} now={now} />
        <ChatChevron open={isOpen()} />
      </View>
      <View class={isOpen() ? "pr-2.5 pb-2 pl-[38px]" : "hidden"}>
        <ChatDetailBody
          details={details}
          onOpenFile={props.onOpenFile}
          id={props.item().id}
          version={props.item}
          label="Output"
        />
      </View>
    </View>
  );
}

function SideGroup(props: {
  readonly testID: string;
  readonly line: string;
  /** What is in progress, said while the list is closed. */
  readonly now: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: JSX.Element;
}) {
  return (
    <View>
      <View
        testID={props.testID}
        role="button"
        accessibilityState={{ expanded: props.open }}
        class={`${ROW} min-h-[34px] px-2.5`}
        onPress={props.onToggle}
      >
        <Text class="shrink-0 font-medium text-fg select-none">{props.line}</Text>
        <If when={props.now !== "" && !props.open}>
          <Text class="min-w-0 shrink truncate select-none">{props.now}</Text>
        </If>
        <ChatChevron open={props.open} />
      </View>
      <If when={props.open}>
        <Scroll class="max-h-[224px]">{props.children}</Scroll>
      </If>
    </View>
  );
}

/** A mark for how it stands, its words, and right after them how long it runs or that it failed. */
function SideWords(props: {
  readonly item: Accessor<ChatWorkItem>;
  readonly now: Accessor<number>;
}) {
  const state = () => props.item().state;
  const running = () => state() === WORK.running;
  const mark = () => {
    if (state() === WORK.done) return <Icon name="check" size="sm" tone="muted" />;
    if (running()) return <View class="w-[7px] h-[7px] rounded-(--radius-capsule) bg-fg" />;
    if (state() !== "unspecified") return null;
    return (
      <View class="w-[7px] h-[7px] rounded-(--radius-capsule) border-[1.5px] border-line-control" />
    );
  };
  return (
    <>
      <View class="w-[30px] shrink-0 items-center justify-center">{mark}</View>
      <Text class={`min-w-0 shrink ${running() ? "text-fg" : "text-fg-muted"}`}>
        {props.item().text}
      </Text>
      <If when={running() && props.item().since > 0}>
        <Text class="shrink-0 text-fg-subtle tabular-nums">
          {elapsed(props.now() - props.item().since)}
        </Text>
      </If>
      <If when={state() === WORK.failed}>
        <Text class="shrink-0 text-danger">Failed</Text>
      </If>
    </>
  );
}

/** What is wrong with the whole chat: one bold sentence, one line, and the way on. */
export function ChatProblem(props: {
  readonly title: string;
  readonly text?: string;
  /** The first one is the way on. */
  readonly actions: readonly {
    readonly id: string;
    readonly label: string;
    readonly run: () => void;
  }[];
}) {
  return (
    <View testID="chat-problem" role="status" class="gap-3 px-[18px] py-4">
      <View class="gap-0.5">
        <Text class="text-(--text-body-xl) leading-[22px] font-semibold text-fg">
          {props.title}
        </Text>
        <If when={props.text}>
          <Text class="text-(--text-body) leading-[20px] text-fg-muted">{props.text}</Text>
        </If>
      </View>
      <View class="flex-row gap-2">
        {props.actions.map(({ id, label, run }, index) => (
          <CapsuleButton
            testID={`chat-problem-${id}`}
            size="lg"
            tone={index === 0 ? "primary" : "filled"}
            label={label}
            onPress={run}
          />
        ))}
      </View>
    </View>
  );
}
