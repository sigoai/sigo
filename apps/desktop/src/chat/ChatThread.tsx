import { type Accessor, computed, effect, List, signal, Text, untracked, View } from "nsh";

import { glassClass, glassStyle, Icon, WorkingText } from "../ui/index.ts";
import { imagePath } from "./chat-attachments.ts";
import { type ChatFollow, FOLLOW_SLACK } from "./chat-follow.ts";
import type { ChatModel } from "./chat-model.ts";
import { steady } from "./chat-session.ts";
import type { ChatSent } from "./chat-state.ts";
import { dayLabel, elapsed, startsDay } from "./chat-words.ts";
import { ChatBubble, type ChatImages } from "./ChatBubble.tsx";
import { type ChatRowActions, ChatRowView } from "./ChatRows.tsx";

export interface ChatThreadProps extends Omit<ChatRowActions, "details"> {
  readonly paneId: string;
  readonly chat: ChatModel;
  readonly follow: ChatFollow;
  /** Height of the composer that floats over the end of the conversation. */
  readonly room: Accessor<number>;
}

const COLUMN = "w-full max-w-[720px] self-center px-5";

/** The conversation, at its end until the person scrolls up (`ChatThread`, decision 0091). */
export function ChatThread(props: ChatThreadProps) {
  const { chat, follow } = props;
  const rows = chat.session.rows;
  const lastId = computed(() => rows().at(-1)?.id);
  /** The first row of each day, which the day stands above. */
  const days = computed(() => {
    const first = new Set<string>();
    let before: number | undefined;
    for (const { id, at } of rows()) {
      if (startsDay(before, at)) first.add(id);
      before = at;
    }
    return first;
  });
  const older = computed(() => chat.session.view().state?.older ?? false);
  const loadingOlder = signal(false);
  const loadOlder = () => {
    if (!older() || loadingOlder()) return;
    loadingOlder.set(true);
    // Without a reply nothing is lost: scrolling up asks again.
    void chat.session
      .loadOlder()
      .catch(() => undefined)
      .then(() => loadingOlder.set(false));
  };
  const details = {
    ...chat.details,
    toggle: (id: string) => {
      if (!chat.details.isOpen(id)) follow.open();
      chat.details.toggle(id);
    },
  };

  effect(() => {
    chat.details.found();
    untracked(follow.grow);
  });
  effect(() => {
    props.room();
    untracked(follow.settle);
  });

  return (
    <View class="relative flex-1" selectable>
      <List
        ref={follow.list}
        smoothWheel
        testID={`chat-list-${props.paneId}`}
        each={rows()}
        keyExtractor={(row) => row.id}
        estimatedItemSize={76}
        alignment="bottom"
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: FOLLOW_SLACK }}
        onLoadMoreAtStart={loadOlder}
        onScroll={follow.onScroll}
        // With the 16 under every row: 40 between the last message and the message field.
        contentStyle={{ paddingTop: 20, paddingBottom: 24 + props.room() }}
        scrollbarInset={{ bottom: props.room() }}
        style={{ flex: 1 }}
        header={() =>
          loadingOlder() ? (
            <View testID="chat-loading-older" role="status" class="items-center pb-4">
              <WorkingText class="text-(--text-label)" text="Loading earlier messages" />
            </View>
          ) : null
        }
        footer={() => <ChatTail {...props} />}
      >
        {(row) => (
          <View class={COLUMN}>
            <If when={days().has(row().id)}>
              <Text class="pb-4 self-center text-(--text-label) text-fg-subtle">
                {dayLabel(row().at)}
              </Text>
            </If>
            <ChatRowView
              row={row}
              last={() => row().id === lastId()}
              streaming={() => row().id === lastId() && chat.working() !== null}
              details={details}
              onOpenFile={props.onOpenFile}
              imageOf={props.imageOf}
              filePlace={props.filePlace}
              copiedId={props.copiedId}
              onCopy={props.onCopy}
              onUndo={props.onUndo}
              onViewChanges={props.onViewChanges}
            />
          </View>
        )}
      </List>
      <If when={follow.unseen() > 0}>
        <View
          class="absolute inset-x-0 items-center"
          style={{ bottom: props.room() + 10, pointerEvents: "box-none" }}
        >
          <View
            testID="chat-jump-to-latest"
            role="button"
            class={`h-[28px] flex-row items-center gap-1.5 rounded-(--radius-capsule) ${glassClass("bg-surface-popover border-[0.5px] border-line shadow-md")} pl-2.5 pr-3 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-line-focus cursor-default`}
            style={glassStyle()}
            onPress={() => follow.toEnd(true)}
          >
            <Icon name="arrow-down" size="xs" />
            <Text class="text-(--text-label) font-medium text-fg select-none">
              {follow.unseen() === 1 ? "1 new message" : `${follow.unseen()} new messages`}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

function SentMessages(props: ChatImages & { readonly messages: Accessor<readonly ChatSent[]> }) {
  return (
    <Each of={props.messages()} key={(message) => message.id}>
      {(message) => (
        <View class="pb-4">
          <ChatBubble
            testID={`chat-sent-${message().id}`}
            text={message().text}
            images={message().images.map(imagePath)}
            imageOf={props.imageOf}
            onOpenFile={props.onOpenFile}
          />
        </View>
      )}
    </Each>
  );
}

/** What stands after the rows: the line of what runs now, and messages that are not rows yet. */
function ChatTail(props: ChatThreadProps) {
  const { chat } = props;
  const sent = steady(() => chat.session.view().sent);
  const queued = steady(() => chat.status()?.queued ?? []);
  const working = chat.working;
  /** Its row can come long after the agent began with it; one sent during a turn waits below. */
  const startsWork = ({ at }: ChatSent) => {
    const since = working()?.since;
    return since === undefined || at + (chat.session.view().state?.clock ?? 0) <= since;
  };
  return (
    <View ref={props.follow.tail} class={COLUMN}>
      <SentMessages {...props} messages={() => sent().filter(startsWork)} />
      <If when={(working()?.line ?? "") !== ""}>
        <View testID="chat-now" role="status" class="flex-row items-center gap-2 pb-4">
          <WorkingText text={working()?.line ?? ""} />
          <Text class="shrink-0 text-(--text-body-lg) text-fg-subtle tabular-nums select-none">
            {elapsed(chat.now() - (working()?.since ?? chat.now()))}
          </Text>
        </View>
      </If>
      <SentMessages {...props} messages={() => sent().filter((message) => !startsWork(message))} />
      <If when={sent().length > 0 && !working()}>
        <View testID="chat-starting" role="status" class="pb-4">
          <WorkingText text="Starting" />
        </View>
      </If>
      <Each of={queued()} key={(message) => message.id}>
        {(message) => (
          <View class="gap-1 pb-4">
            <ChatBubble
              testID={`chat-queued-${message().id}`}
              text={message().text}
              images={[]}
              imageOf={props.imageOf}
              onOpenFile={props.onOpenFile}
            />
            <Text class="self-end pr-1 text-(--text-label) text-fg-subtle">
              Waits for this turn to end
            </Text>
          </View>
        )}
      </Each>
      <If when={chat.sentence() !== ""}>
        <Text
          testID="chat-sentence"
          class="pb-4 text-(--text-body-lg) leading-[21px] text-fg-muted"
        >
          {chat.sentence()}
        </Text>
      </If>
    </View>
  );
}
