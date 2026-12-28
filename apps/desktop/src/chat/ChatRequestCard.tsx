import { type Accessor, Text, View, type ViewRef } from "nsh";
import { TextView } from "nsh/base";

import { bindOptionArrows } from "../shortcuts/answer-keys.ts";
import { Icon, Scroll } from "../ui/index.ts";
import type { ChatAnswers } from "./chat-answers.ts";
import type { ChatAnswered, ChatOption, ChatRequest } from "./chat-state.ts";
import { ChangedFile, ChatLines, type OpenChatFile } from "./ChatLines.tsx";

/** More options than this scroll inside the card; the one that is cut shows that there are more. */
const SHOWN_OPTIONS = 6;
const BODY = "text-(--text-body) leading-[20px]";
const QUESTION = "px-[18px] text-(--text-body-xl) leading-[22px]";

export interface ChatRequestCardProps {
  readonly answers: ChatAnswers;
  /** Whether number and arrow keys answer now. Keys are shown only while they work (rule A6). */
  readonly keysWork: Accessor<boolean>;
  readonly onOpenFile: OpenChatFile;
}

/**
 * What an agent asks (`RequestCard`, decision 0198): the question, what it is about, and the
 * options as rows as wide as the card, all alike (rule A5). The card at the bottom of the chat
 * draws its frame.
 */
export function ChatRequestCard(props: ChatRequestCardProps) {
  const { answers } = props;
  const questions = () => answers.request()?.questions.length ?? 0;
  const about = () => (answers.step() === 0 ? (answers.request()?.about ?? "") : "");
  return (
    <View
      testID="chat-request-card"
      role="region"
      accessibilityLabel="Waiting for reply"
      class="min-w-0 pt-4 pb-2"
    >
      <If when={questions() > 1}>
        <QuestionStep answers={answers} count={questions()} />
      </If>
      <Text class={`${QUESTION} font-semibold text-fg`}>{answers.question()?.text}</Text>
      <If when={about() !== ""}>
        <TextView
          markdown={about()}
          selectable
          codeBlockScrollbar={false}
          class={`mt-0.5 px-[18px] ${BODY} text-fg-muted`}
        />
      </If>
      <If when={answers.question()?.several}>
        <Text class={`mt-0.5 px-[18px] ${BODY} text-fg-muted`}>You can choose more than one.</Text>
      </If>
      <If when={answers.request()?.command}>
        <View
          accessibilityLabel="Will run"
          class="mx-[18px] mt-2.5 rounded-(--radius-row) corner-squircle bg-fill-faint px-3 py-[9px]"
        >
          <Text class={`font-mono ${BODY} text-fg select-text`}>{answers.request()?.command}</Text>
        </View>
      </If>
      <If when={(answers.request()?.files.length ?? 0) > 0}>
        <RequestFiles files={() => answers.request()?.files ?? []} onOpenFile={props.onOpenFile} />
      </If>
      <If when={answers.problem() !== ""}>
        <Text role="status" class={`mt-2 px-[18px] ${BODY} text-danger`}>
          {answers.problem()}
        </Text>
      </If>
      <If when={(answers.question()?.options.length ?? 0) > 0}>
        <RequestOptions answers={answers} keysWork={props.keysWork} />
      </If>
    </View>
  );
}

function QuestionStep(props: { readonly answers: ChatAnswers; readonly count: number }) {
  const at = () => props.answers.step() + 1;
  const label = () => `Question ${at()} of ${props.count}`;
  return (
    <If
      when={at() > 1}
      else={
        <Text class="h-[24px] px-[18px] text-(--text-label) leading-[24px] text-fg-muted">
          {label()}
        </Text>
      }
    >
      <View
        testID="chat-request-back"
        role="button"
        accessibilityLabel={`${label()}. Back to question ${at() - 1}`}
        class="ml-2.5 -mt-1 mb-0.5 h-[24px] self-start flex-row items-center gap-1 rounded-(--radius-inner) pl-1.5 pr-2 text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
        onPress={props.answers.back}
      >
        <Icon name="chevron-left" size="xs" tone="muted" />
        <Text class="text-(--text-label) select-none">{label()}</Text>
      </View>
    </If>
  );
}

function RequestFiles(props: {
  readonly files: Accessor<ChatRequest["files"]>;
  readonly onOpenFile: OpenChatFile;
}) {
  return (
    <Scroll class="mt-1.5 max-h-[224px]" contentClass="gap-1 px-2">
      <Each of={props.files()} key={(file) => file.path}>
        {(file) => (
          <View>
            <ChangedFile file={file} onOpenFile={props.onOpenFile} />
            <If when={file().lines.length > 0}>
              <ChatLines lines={() => file().lines} label="Changes" />
            </If>
          </View>
        )}
      </Each>
    </Scroll>
  );
}

function RequestOptions(props: Pick<ChatRequestCardProps, "answers" | "keysWork">) {
  const { answers } = props;
  const options = () => answers.question()?.options ?? [];
  const rows: ViewRef[] = [];
  bindOptionArrows({
    face: () => `${answers.request()?.id}/${answers.question()?.id}`,
    enabled: props.keysWork,
    options: () => rows.slice(0, options().length),
  });
  const list = () => (
    <Each of={options()} key={(option) => option.id}>
      {(option, index) => (
        <OptionRow
          option={option}
          number={() => (index() < 9 ? String(index() + 1) : "")}
          ticked={() =>
            answers.question()?.several ? answers.ticked().includes(option().id) : null
          }
          keysWork={props.keysWork}
          onRef={(view) => {
            rows[index()] = view;
          }}
          onPress={() => answers.choose(option())}
        />
      )}
    </Each>
  );
  return (
    <View role="group" accessibilityLabel="Options" class="mt-1.5">
      <If when={options().length > SHOWN_OPTIONS} else={<View class="px-2">{list()}</View>}>
        <Scroll testID="chat-request-options" class="max-h-[224px]" contentClass="px-2">
          {list()}
        </Scroll>
      </If>
    </View>
  );
}

interface OptionRowProps {
  readonly option: Accessor<ChatOption>;
  readonly number: Accessor<string>;
  /** Null in a question that takes one answer. */
  readonly ticked: Accessor<boolean | null>;
  readonly keysWork: Accessor<boolean>;
  readonly onRef: (view: ViewRef) => void;
  readonly onPress: () => void;
}

function OptionRow(props: OptionRowProps) {
  const ticks = () => props.ticked() !== null;
  // Without a number or a box the words start under the question (decision 0221).
  const bare = () => !ticks() && !props.keysWork();
  return (
    <View
      testID={`chat-option-${props.option().id}`}
      role={ticks() ? "checkbox" : "button"}
      accessibilityState={ticks() ? { checked: props.ticked() === true } : {}}
      accessibilityLabel={
        props.keysWork() && props.number() !== ""
          ? `${props.option().label}, key ${props.number()}`
          : props.option().label
      }
      ref={props.onRef}
      class={`min-h-[34px] flex-row items-start gap-2 rounded-(--radius-row) py-[7px] pr-2.5 ${bare() ? "pl-2.5" : ""} hover:bg-fill-hover active:bg-fill-selected focus-visible:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus cursor-default`}
      onPress={props.onPress}
    >
      <If
        when={ticks()}
        else={
          <If when={!bare()}>
            <Text class="w-[30px] shrink-0 text-center text-(--text-body) leading-[20px] text-fg-subtle tabular-nums select-none">
              {props.number()}
            </Text>
          </If>
        }
      >
        <View
          class={`mx-[7px] my-0.5 w-[16px] h-[16px] shrink-0 items-center justify-center rounded-(--radius-inner) ${props.ticked() ? "bg-fill-primary" : "border-[1.5px] border-line-control"}`}
        >
          <If when={props.ticked()}>
            <Icon name="check" size="xs" tone="on-primary" />
          </If>
        </View>
      </If>
      <View class="min-w-0 flex-1">
        <Text class="text-(--text-body-lg) text-fg">{props.option().label}</Text>
        <If when={props.option().description !== ""}>
          <Text class="text-(--text-body) text-fg-muted">{props.option().description}</Text>
        </If>
      </View>
    </View>
  );
}

/** Somebody else answered first: it says where and what for a moment (rule A13). */
export function AnsweredCard(props: { readonly answered: Accessor<ChatAnswered> }) {
  return (
    <View
      testID="chat-answered-card"
      role="region"
      accessibilityLabel="Answered"
      class="gap-1 py-3.5"
    >
      <Text class={`${QUESTION} font-medium text-fg-muted`}>{props.answered().question}</Text>
      <View role="status" class="flex-row gap-2 px-[18px] text-(--text-body-lg)">
        <Text class="shrink-0 text-fg-muted">
          {props.answered().device === "" ? "Answered" : `Answered on ${props.answered().device}`}
        </Text>
        <Text class="min-w-0 flex-1 text-fg">{props.answered().answer}</Text>
      </View>
    </View>
  );
}
