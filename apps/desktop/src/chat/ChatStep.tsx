import { type Accessor, computed, effect, type JSX, Text, View } from "nsh";
import { TextView } from "nsh/base";

import { Icon, WorkingText } from "../ui/index.ts";
import type { ChatDetails } from "./chat-details.ts";
import { type ChatDetail, type ChatStep, STEP, WORK } from "./chat-state.ts";
import { elapsed } from "./chat-words.ts";
import { ChatLines, DiffCounts, type OpenChatFile } from "./ChatLines.tsx";

// What the agent did, as quiet lines that read as sentences and open in place (`ChatToolRow` and
// `ChatBlocks`, decision 0199).

/** Lines a body shows before it offers all of them. */
const BODY_LINES = 12;

export interface ChatOpening {
  readonly details: ChatDetails;
  readonly onOpenFile: OpenChatFile;
}

/** Right after the words it belongs to: right while closed, down while open. */
export function ChatChevron(props: { readonly open: boolean }) {
  return <Icon name={props.open ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />;
}

export interface OpeningLineProps {
  readonly details: ChatDetails;
  /** What it opens to; empty for a line that opens to nothing. */
  readonly id: string;
  /** Color of the words while the line is closed. */
  readonly tone?: "subtle" | "muted";
  readonly testID?: string;
  readonly children: JSX.Element;
}

/** One line of text. With an `id` it is a button that opens in place. */
export function OpeningLine(props: OpeningLineProps) {
  const opens = () => props.id !== "";
  const open = () => opens() && props.details.isOpen(props.id);
  const color = () => (open() || props.tone === "muted" ? "text-fg-muted" : "text-fg-subtle");
  return (
    <View
      {...(props.testID !== undefined && { testID: props.testID })}
      class={`min-h-[20px] max-w-full self-start flex-row items-center gap-1.5 text-(--text-body-lg) cursor-default ${color()} ${opens() ? "rounded-(--radius-inner) hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus" : ""}`}
      {...(opens() && {
        role: "button" as const,
        accessibilityState: { expanded: open() },
        onPress: () => props.details.toggle(props.id),
      })}
    >
      {props.children}
      {() => (opens() ? <ChatChevron open={open()} /> : null)}
    </View>
  );
}

/** What a step's body is, for a screen reader. */
const BODY_LABELS: Readonly<Record<number, string>> = {
  [STEP.command]: "Output",
  [STEP.file]: "Part of the file",
  [STEP.edit]: "Changes",
  [STEP.search]: "Places found",
};

const words = (text: () => string, look: string) => (
  <>{() => (text() === "" ? null : <Text class={look}>{text()}</Text>)}</>
);

/** One step: what was done, to what, and how it ended when it did not simply end. */
export function ChatStepLine(props: ChatOpening & { readonly step: Accessor<ChatStep> }) {
  const step = props.step;
  const running = computed(() => step().state === WORK.running);
  const note = () => step().note || (step().state === WORK.stopped ? "stopped" : "");
  return (
    <View class="min-w-0">
      <OpeningLine
        testID={`chat-step-${step().id}`}
        details={props.details}
        id={step().opens ? step().id : ""}
      >
        {() =>
          running() ? (
            <WorkingText text={step().verb} />
          ) : (
            <Text class="shrink-0">{step().verb}</Text>
          )
        }
        {words(
          () => step().subject,
          step().kind === STEP.command
            ? "min-w-0 shrink truncate font-mono text-(--text-body)"
            : "min-w-0 shrink truncate",
        )}
        {() =>
          step().added > 0 || step().removed > 0 ? (
            <DiffCounts added={step().added} removed={step().removed} />
          ) : null
        }
        {words(() => note() && `· ${note()}`, "shrink-0")}
        {words(() => step().problem, "shrink-0 text-danger")}
        {words(
          () => (running() && step().durationMs > 0 ? elapsed(step().durationMs) : ""),
          "shrink-0 tabular-nums",
        )}
      </OpeningLine>
      <ChatDetailBody
        details={props.details}
        onOpenFile={props.onOpenFile}
        id={step().opens ? step().id : ""}
        version={step}
        label={BODY_LABELS[step().kind] ?? "What it found"}
      />
    </View>
  );
}

export interface ChatDetailBodyProps extends ChatOpening {
  readonly id: string;
  /** The row or the step: what is behind it is read again when it says something else. */
  readonly version: Accessor<unknown>;
  readonly label: string;
  /** Shown without a press. */
  readonly always?: boolean;
}

/** What is behind a line, while it is open. */
export function ChatDetailBody(props: ChatDetailBodyProps) {
  const open = computed(
    () => props.id !== "" && (props.always === true || props.details.isOpen(props.id)),
  );
  effect(() => {
    if (open()) props.details.read(props.id, JSON.stringify(props.version()));
  });
  const detail = () => (open() ? props.details.detail(props.id) : undefined);
  const shown = computed(() => {
    if (!open()) return "closed";
    if (detail() === undefined) return "loading";
    return detail() ? "detail" : "failed";
  });
  return (
    <>
      {() => {
        if (shown() === "closed") return null;
        if (shown() === "loading") {
          return (
            <View role="status" class="pt-2 pl-4">
              <WorkingText text="Loading" />
            </View>
          );
        }
        if (shown() === "failed") {
          return (
            <View role="status" class="flex-row gap-1 pt-2 pl-4 text-(--text-body-lg)">
              <Text class="text-fg-subtle">This did not load.</Text>
              <TextAction label="Try again" onPress={() => props.details.retry(props.id)} />
            </View>
          );
        }
        return (
          <Detail
            details={props.details}
            onOpenFile={props.onOpenFile}
            id={props.id}
            label={props.label}
            always={props.always === true}
            detail={detail}
          />
        );
      }}
    </>
  );
}

function TextAction(props: {
  readonly label: string;
  readonly testID?: string;
  readonly onPress: () => void;
}) {
  return (
    <View
      role="button"
      {...(props.testID !== undefined && { testID: props.testID })}
      class="shrink-0 rounded-(--radius-inner) text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
      onPress={props.onPress}
    >
      <Text class="font-medium select-none">{props.label}</Text>
    </View>
  );
}

function Detail(
  props: Omit<ChatDetailBodyProps, "version"> & {
    readonly detail: () => ChatDetail | null | undefined;
  },
) {
  // It keeps what it showed while the block around it goes away.
  const detail = computed<ChatDetail | undefined>((last) => props.detail() ?? last);
  const steps = computed(() => detail()?.steps ?? []);
  const text = computed(() => detail()?.text ?? "");
  const lines = computed(() => detail()?.lines ?? []);
  const file = () => detail()?.file ?? "";
  const cut = () => lines().length > BODY_LINES && !props.details.isWhole(props.id);
  const shownLines = computed(() => (cut() ? lines().slice(0, BODY_LINES) : lines()));
  const more = () => {
    if (file() !== "") {
      return {
        label: detail()?.diff ? "Open changes" : "Open file",
        run: () => props.onOpenFile({ path: file(), ...(detail()?.diff && { diff: lines() }) }),
      };
    }
    return cut()
      ? {
          label: `Show all ${lines().length} lines`,
          run: () => props.details.showWhole(props.id),
        }
      : null;
  };
  return (
    <View testID={`chat-detail-${props.id}`} class={props.always ? "w-full" : "w-full pt-2"}>
      {() =>
        steps().length > 0 ? (
          <View role="group" accessibilityLabel="Steps" class="pl-4 gap-1.5">
            <Each of={steps()} key={(step) => step.id}>
              {(step) => (
                <ChatStepLine details={props.details} onOpenFile={props.onOpenFile} step={step} />
              )}
            </Each>
          </View>
        ) : null
      }
      {() =>
        text() === "" ? null : (
          <View class={steps().length > 0 ? "pt-2 pl-4" : "pl-4"}>
            <TextView
              markdown={text()}
              selectable
              codeBlockScrollbar={false}
              class="max-w-[520px] text-(--text-body-lg) leading-[21px] text-fg-muted"
            />
          </View>
        )
      }
      {() => (lines().length > 0 ? <ChatLines lines={shownLines} label={props.label} /> : null)}
      {() => {
        const action = more();
        const foot = detail()?.foot ?? "";
        if (foot === "" && !action) return null;
        return (
          <View class="flex-row items-center gap-3 pt-1.5 text-(--text-label) text-fg-subtle">
            {foot === "" ? null : <Text class="min-w-0 shrink tabular-nums">{foot}</Text>}
            {action ? (
              <TextAction
                testID={`chat-detail-more-${props.id}`}
                label={action.label}
                onPress={action.run}
              />
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
