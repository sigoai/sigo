import { type Accessor, Image, type JSX, reduceMotion, signal, Text, View } from "nsh";

import { CapsuleButton, Icon, Scroll } from "../ui/index.ts";
import type { ChatModel } from "./chat-model.ts";
import { steady } from "./chat-session.ts";
import { type ChatWorkItem, WORK } from "./chat-state.ts";
import { elapsed } from "./chat-words.ts";
import type { OpenChatFile } from "./ChatLines.tsx";
import { ChatChevron, ChatDetailBody } from "./ChatStep.tsx";

const ROW =
  "flex-row items-center gap-2 rounded-(--radius-row) text-(--text-body) text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default";

const QUARTER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2.58 2.58a6.25 6.25 0 0 1 8.84 0" stroke="black" stroke-width="1.5"/></svg>',
)}`;

/**
 * What goes on beside the text (`ChatThread`, `plan` and `agents`): the agent's plan, and work in
 * the background (decision 0251). One line each, and one of them shows its list.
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
            line="Plan"
            now={shown().now}
            count={doneOf(shown().tasks)}
            open={open() === "tasks"}
            onToggle={() => toggle("tasks")}
          >
            <Each of={shown().tasks} key={(task) => task.id}>
              {(task) => (
                <View class="min-h-[28px] flex-row items-center gap-2 px-2.5">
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
        class={`${ROW} min-h-[28px] px-2.5`}
        onPress={() => details.toggle(props.item().id)}
      >
        <SideWords item={props.item} now={now} />
        <ChatChevron open={isOpen()} />
      </View>
      <View class={isOpen() ? "pr-2.5 pb-2 pl-[34px]" : "hidden"}>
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
  /** What is in progress, said in place of the name while the list is closed. */
  readonly now: string;
  /** Stands at the end of the line. */
  readonly count?: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: JSX.Element;
}) {
  const runs = () => props.now !== "" && !props.open;
  return (
    <View>
      <View
        testID={props.testID}
        role="button"
        accessibilityState={{ expanded: props.open }}
        class={`${ROW} min-h-[34px] px-2.5`}
        onPress={props.onToggle}
      >
        <If when={runs()}>
          <View class="w-4 shrink-0 items-center justify-center">
            <Ring turns />
          </View>
        </If>
        <Text class="min-w-0 shrink truncate font-medium text-fg select-none">
          {runs() ? props.now : props.line}
        </Text>
        <If when={props.count}>
          <Text class="ml-auto shrink-0 text-fg-subtle tabular-nums select-none">
            {props.count}
          </Text>
        </If>
        <ChatChevron open={props.open} />
      </View>
      <If when={props.open}>
        <Scroll class="max-h-[224px]">{props.children}</Scroll>
      </If>
    </View>
  );
}

/** "2 of 4" */
const doneOf = (tasks: readonly ChatWorkItem[]) =>
  `${tasks.filter((task) => task.state === WORK.done).length} of ${tasks.length}`;

/** Empty for what waits; with a dark quarter that goes round for what is in progress. */
function Ring(props: { readonly turns: boolean }) {
  return (
    <View class="relative w-[14px] h-[14px] shrink-0">
      <View class="absolute inset-0 rounded-(--radius-capsule) border-[1.5px] border-line-control" />
      <If when={props.turns}>
        <Image
          src={QUARTER}
          accessible={false}
          class={`absolute inset-0 w-[14px] h-[14px] tint-fg ${reduceMotion() ? "" : "animate-spin"}`}
        />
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
    if (state() === WORK.done) {
      return (
        <View class="w-[14px] h-[14px] items-center justify-center rounded-(--radius-capsule) bg-fg-subtle">
          <Icon name="check" size="xs" tone="on-primary" />
        </View>
      );
    }
    return running() || state() === "unspecified" ? <Ring turns={running()} /> : null;
  };
  const look = () => {
    if (running()) return "font-medium text-fg";
    return state() === WORK.done ? "text-fg-subtle" : "text-fg-muted";
  };
  return (
    <>
      <View class="w-4 shrink-0 items-center justify-center">{mark}</View>
      <Text class={`min-w-0 shrink ${look()}`}>{props.item().text}</Text>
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
