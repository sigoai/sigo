import { type Accessor, Text, View } from "nsh";

import { AgentMark } from "../ui/index.ts";

// What stands in the place of the messages while there are none (`ChatThread`).

const IDEAS = [
  "Fix the failing check",
  "Explain this repo to me",
  "Write a test for my last change",
] as const;

/** Nothing was said yet: a question, where the agent is, and three ideas. */
export function ChatStart(props: {
  readonly agent: Accessor<string>;
  readonly agentName: Accessor<string>;
  readonly folder: Accessor<string>;
  /** Puts an idea into the message field; not for a device that may only look. */
  readonly onIdea: Accessor<((idea: string) => void) | null>;
}) {
  const folder = () => props.folder().split("/").findLast(Boolean);
  return (
    <View testID="chat-start" class="flex-1 items-center justify-center px-5 pb-10">
      <AgentMark agent={props.agent()} fallback="agent" class="w-8 h-8" />
      <Text role="header" class="mt-4 mb-1 text-[20px] leading-[28px] font-semibold text-fg">
        What should we work on?
      </Text>
      <Text class="text-(--text-body-lg) leading-[21px] text-center text-fg-muted">
        {folder()
          ? `${props.agentName()} is ready in ${folder()}.`
          : `${props.agentName()} is ready.`}
      </Text>
      {() => {
        const take = props.onIdea();
        return take ? (
          <View class="mt-3.5 flex-row flex-wrap justify-center gap-1">
            {IDEAS.map((idea, index) => (
              <View
                testID={`chat-idea-${index + 1}`}
                role="button"
                class="h-[30px] items-center justify-center rounded-(--radius-row) px-2.5 text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
                onPress={() => take(idea)}
              >
                <Text class="text-(--text-body) select-none">{idea}</Text>
              </View>
            ))}
          </View>
        ) : null;
      }}
    </View>
  );
}

/** One sentence that says why there is no conversation here. */
export function ChatSentence(props: { readonly text: string }) {
  return (
    <View testID="chat-sentence" role="status" class="flex-1 items-center justify-center px-10">
      <Text class="text-(--text-body-lg) leading-[21px] text-center text-fg-muted">
        {props.text}
      </Text>
    </View>
  );
}

const BARS = [["92%", "84%", "38%"], ["44%"], ["88%", "61%"]] as const;

/** The first rows are on their way: the shape of a conversation. */
export function ChatLoading() {
  return (
    <View
      testID="chat-loading"
      role="status"
      accessibilityLabel="Loading the conversation"
      class="w-full max-w-[720px] flex-1 self-center justify-end gap-[22px] px-5 pt-5 pb-10"
    >
      <View class="w-[46%] h-[42px] self-end rounded-(--radius-bubble) bg-fill-faint" />
      {BARS.map((paragraph) => (
        <View class="gap-3">
          {paragraph.map((width) => (
            <View class="h-[10px] rounded-(--radius-capsule) bg-fill-faint" style={{ width }} />
          ))}
        </View>
      ))}
    </View>
  );
}
