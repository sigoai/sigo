import { type Accessor, computed, type JSX, Text, View } from "nsh";
import { TextView } from "nsh/base";

import { WorkingText } from "../ui/index.ts";
import {
  type ChatAgent,
  type ChatNotice,
  type ChatRow,
  type ChatStep,
  type ChatSteps,
  type ChatYou,
  TONE,
  WORK,
} from "./chat-state.ts";
import { elapsed, timeOfDay } from "./chat-words.ts";
import { ChatBubble, type ChatImages } from "./ChatBubble.tsx";
import { ChatChanges, type ChatChangesProps } from "./ChatChanges.tsx";
import { ChatDetailBody, type ChatOpening, ChatStepLine, OpeningLine } from "./ChatStep.tsx";

// The rows of a conversation (`ChatThread` and `ChatBlocks`), drawn as the computer sends them.

export interface ChatRowActions
  extends ChatOpening, ChatImages, Pick<ChatChangesProps, "onUndo" | "onViewChanges"> {
  /** The row whose words were just copied. */
  readonly copiedId: Accessor<string>;
  readonly onCopy: (id: string, text: string) => void;
}

export interface ChatRowViewProps extends ChatRowActions {
  readonly row: Accessor<ChatRow>;
  /** The conversation ends with this row. */
  readonly last: Accessor<boolean>;
  /** Its words are still coming. */
  readonly streaming: Accessor<boolean>;
}

type Kind = NonNullable<ChatRow["kind"]>;

/** What the row says while it is a `name` row. A list cell that gets another row keeps the last one. */
function rowAs<Name extends Kind["case"]>(row: Accessor<ChatRow>, name: Name) {
  type Value = Extract<Kind, { readonly case: Name }>["value"];
  return computed<Value | undefined>((before) => {
    const { kind } = row();
    return kind?.case === name ? (kind.value as Value) : before;
  });
}

export function ChatRowView(props: ChatRowViewProps) {
  const kind = computed(() => props.row().kind?.case);
  const end = computed(() => props.row().end);
  const files = computed(() => end()?.files ?? []);
  const isYou = () => kind() === "you";
  const said = () => {
    const { kind: now } = props.row();
    return now?.case === "reply" || now?.case === "you" ? now.value.text : "";
  };
  const note = () => {
    if (isYou()) return props.row().at > 0 ? timeOfDay(props.row().at) : "";
    const { at = 0, durationMs = 0 } = end() ?? {};
    return [at > 0 && timeOfDay(at), durationMs > 0 && `worked for ${elapsed(durationMs)}`]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <View testID={`chat-row-${props.row().id}`} class="group relative gap-4 pb-4">
      <RowBody
        details={props.details}
        onOpenFile={props.onOpenFile}
        imageOf={props.imageOf}
        row={props.row}
        kind={kind}
        streaming={props.streaming}
      />
      {() =>
        files().length > 0 ? (
          <ChatChanges
            files={files}
            onOpenFile={props.onOpenFile}
            onViewChanges={props.onViewChanges}
            onUndo={() => (props.last() ? props.onUndo() : null)}
          />
        ) : null
      }
      {() =>
        end() || isYou() ? (
          <RowNote
            id={props.row().id}
            text={said}
            note={note}
            atEnd={isYou()}
            copiedId={props.copiedId}
            onCopy={props.onCopy}
          />
        ) : null
      }
    </View>
  );
}

interface RowOf extends ChatOpening {
  readonly row: Accessor<ChatRow>;
}

function RowBody(
  props: RowOf &
    ChatImages &
    Pick<ChatRowViewProps, "streaming"> & {
      readonly kind: Accessor<Kind["case"] | undefined>;
    },
) {
  return (
    <>
      {() => {
        const { row } = props;
        const opening = { details: props.details, onOpenFile: props.onOpenFile, row };
        switch (props.kind()) {
          case "you":
            return <YouRow {...opening} imageOf={props.imageOf} you={rowAs(row, "you")} />;
          case "reply": {
            const reply = rowAs(row, "reply");
            return (
              <TextView
                testID={`chat-message-${row().id}`}
                markdown={reply()?.text ?? ""}
                options={{ streaming: props.streaming() }}
                selectable
                codeBlockScrollbar={false}
                codeBlockActions={[{ id: "copy", label: "Copy code" }]}
                class="text-(--text-body-xl) text-fg"
              />
            );
          }
          case "steps":
            return <StepsRow {...opening} steps={rowAs(row, "steps")} />;
          case "agent":
            return <AgentRow {...opening} agent={rowAs(row, "agent")} />;
          case "notice":
            return <NoticeRow {...opening} notice={rowAs(row, "notice")} />;
          default:
            return null;
        }
      }}
    </>
  );
}

/** Under a message, with the pointer on it: a time and Copy, in the room between two rows. */
function RowNote(
  props: Pick<ChatRowActions, "copiedId" | "onCopy"> & {
    readonly id: string;
    readonly text: () => string;
    readonly note: () => string;
    readonly atEnd: boolean;
  },
) {
  const copied = () => props.copiedId() === props.id;
  return (
    <View
      class={`absolute bottom-0 h-[16px] flex-row items-center gap-3 text-(--text-label) text-fg-subtle opacity-0 group-hover:opacity-100 ${props.atEnd ? "right-0" : "left-0"}`}
    >
      {() =>
        props.note() === "" ? null : <Text class="tabular-nums select-none">{props.note()}</Text>
      }
      {() =>
        props.text() === "" ? null : (
          <View
            testID={`chat-copy-row-${props.id}`}
            role="button"
            accessibilityLabel={copied() ? "Copied message" : "Copy message"}
            class="rounded-(--radius-inner) text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
            onPress={() => props.onCopy(props.id, props.text())}
          >
            <Text class="select-none">{copied() ? "Copied" : "Copy"}</Text>
          </View>
        )
      }
    </View>
  );
}

function YouRow(props: RowOf & ChatImages & { readonly you: Accessor<ChatYou | undefined> }) {
  return (
    <View class="gap-4">
      <ChatBubble
        testID={`chat-message-${props.row().id}`}
        text={props.you()?.text ?? ""}
        images={props.you()?.images ?? []}
        imageOf={props.imageOf}
        onOpenFile={props.onOpenFile}
      />
      <ChatDetailBody
        details={props.details}
        onOpenFile={props.onOpenFile}
        // What a command printed is its answer, so it stands there already.
        always
        id={props.you()?.command && props.row().opens ? props.row().id : ""}
        version={props.row}
        label="Output"
      />
    </View>
  );
}

function StepsRow(props: RowOf & { readonly steps: Accessor<ChatSteps | undefined> }) {
  const step = computed(() => props.steps()?.step ?? null);
  const single = computed(() => step() !== null);
  return (
    <>
      {() => {
        // A single step says what it was itself, and opens by its own id.
        if (single()) {
          const one = computed<ChatStep | null>((before) => step() ?? before ?? null);
          return (
            <If when={one()}>
              {(shown) => (
                <ChatStepLine details={props.details} onOpenFile={props.onOpenFile} step={shown} />
              )}
            </If>
          );
        }
        return (
          <OpeningRow {...openingOf(props)} label="Output">
            {() =>
              props.steps()?.running ? (
                <WorkingText text={props.steps()?.line ?? ""} />
              ) : (
                <Text class="min-w-0 shrink truncate">{props.steps()?.line}</Text>
              )
            }
            {() =>
              props.steps()?.problem ? (
                <Text class="shrink-0 text-danger">{props.steps()?.problem}</Text>
              ) : null
            }
          </OpeningRow>
        );
      }}
    </>
  );
}

const openingOf = (props: RowOf): RowOf => ({
  details: props.details,
  onOpenFile: props.onOpenFile,
  row: props.row,
});

/** A line that opens by the id of its row. */
function OpeningRow(
  props: RowOf & {
    readonly label: string;
    readonly tone?: "subtle" | "muted";
    readonly children: JSX.Element;
  },
) {
  const id = () => (props.row().opens ? props.row().id : "");
  return (
    <View class="min-w-0">
      <OpeningLine
        testID={`chat-line-${props.row().id}`}
        details={props.details}
        id={id()}
        tone={props.tone ?? "subtle"}
      >
        {props.children}
      </OpeningLine>
      <ChatDetailBody
        details={props.details}
        onOpenFile={props.onOpenFile}
        id={id()}
        version={props.row}
        label={props.label}
      />
    </View>
  );
}

function AgentRow(props: RowOf & { readonly agent: Accessor<ChatAgent | undefined> }) {
  const agent = props.agent;
  return (
    <OpeningRow {...openingOf(props)} label="What it found" tone="muted">
      <Text class="shrink-0 font-medium text-fg">{agent()?.name}</Text>
      {() =>
        agent()?.state === WORK.running ? (
          <WorkingText text={agent()?.task ?? ""} />
        ) : (
          <Text class="min-w-0 shrink truncate">{agent()?.task}</Text>
        )
      }
      <Text
        class={`shrink-0 max-w-[50%] truncate tabular-nums ${agent()?.state === WORK.failed ? "text-danger" : "text-fg-subtle"}`}
      >
        {agent()?.line}
      </Text>
    </OpeningRow>
  );
}

/** Something that happened to the conversation, in one quiet sentence. */
function NoticeRow(props: RowOf & { readonly notice: Accessor<ChatNotice | undefined> }) {
  const notice = props.notice;
  const divides = () => notice()?.tone === TONE.divider;
  const side = () => (divides() ? <View class="mt-[10px] h-[1px] flex-1 bg-line-hair" /> : null);
  return (
    <View role="status" class="flex-row items-start gap-2.5">
      {side}
      <View class={divides() ? "min-w-0 shrink" : "min-w-0 flex-1"}>
        <OpeningRow {...openingOf(props)} label="Details">
          <Text class={`min-w-0 shrink ${notice()?.tone === TONE.failed ? "text-danger" : ""}`}>
            {notice()?.text}
          </Text>
          {() =>
            notice()?.code ? (
              <Text class="min-w-0 shrink truncate font-mono text-(--text-body)">
                {notice()?.code}
              </Text>
            ) : null
          }
        </OpeningRow>
      </View>
      {side}
    </View>
  );
}
