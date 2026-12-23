import { type Accessor, effect, keymap, signal, Text, View, type ViewRef } from "nsh";

import { ApprovalFacts, mapOperationApprovalSlice } from "../inbox/index.ts";
import { bindOptionArrows } from "../shortcuts/answer-keys.ts";
import { AgentMark, BotMark, CapsuleButton, Icon, QuietButton } from "../ui/index.ts";
import type { HomeAnswer, HomeCard } from "./home-stack.ts";

export interface HomeCardViewProps {
  readonly card: HomeCard;
  /** How long it waits, such as `12m`. */
  readonly time: string;
  readonly problem: Accessor<string>;
  /** Cards behind this one: up to two show an edge. */
  readonly behind: Accessor<number>;
  /** Whether this card takes the keyboard as it comes up. */
  readonly takeFocus: () => boolean;
  /** Whether number and arrow keys answer now. Keys are shown only while they work. */
  readonly keysWork: Accessor<boolean>;
  readonly onAnswer: (answer: HomeAnswer) => void;
  readonly onLater: () => void;
  readonly onOpen: () => void;
  /** `⌘⏎` on the focused card of a guardrail (decision 0173). */
  readonly onApproveKey: () => void;
}

const UNDER = [
  { style: { left: 28, right: 28, bottom: 0, opacity: 0.6 }, from: 2 },
  { style: { left: 14, right: 14, bottom: 7, opacity: 1 }, from: 1 },
] as const;

function Who(props: { readonly card: HomeCard }) {
  const { card } = props;
  if (card.botTone !== null) return <BotMark tone={card.botTone} />;
  if (card.source.kind === "device") return <Icon name="smartphone" size="md" tone="muted" />;
  return <AgentMark agent={card.program} fallback="agent" class="w-[18px] h-[18px]" />;
}

function AnswerRow(props: {
  readonly answer: HomeAnswer;
  readonly keysWork: Accessor<boolean>;
  readonly ref: (view: ViewRef) => void;
  readonly onPress: () => void;
}) {
  return (
    <View
      ref={props.ref}
      testID={`home-answer-${props.answer.key}`}
      role="button"
      accessibilityLabel={props.answer.label}
      class="min-h-[34px] flex-row items-start gap-2.5 px-2.5 py-[7px] rounded-(--radius-row) corner-squircle cursor-default hover:bg-fill-hover active:bg-fill-selected focus-visible:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
      onPress={props.onPress}
    >
      {() =>
        props.keysWork() ? (
          <View class="w-5 h-5 shrink-0 items-center justify-center rounded-(--radius-inner) bg-fill-faint">
            <Text class="text-(--text-label) text-fg-subtle select-none">{props.answer.key}</Text>
          </View>
        ) : null
      }
      <Text class="flex-1 text-(--text-body-lg) leading-[20px] text-fg select-none">
        {props.answer.label}
      </Text>
    </View>
  );
}

/** The card in front of the stack (`DeskHome`, decisions 0169, 0173 and 0174). */
export function HomeCardView(props: HomeCardViewProps) {
  const { card } = props;
  const focused = signal(false);
  const buttons = card.rows ? [] : card.answers;
  /** Words of an agent or a Bot. None stands out; what Sigo names itself has one filled button. */
  const asks = card.source.kind === "agent";
  const options: ViewRef[] = [];
  const box = signal<ViewRef | undefined>(undefined);
  effect(() => {
    const view = box();
    if (view && props.takeFocus()) view.focus();
  });
  if (asks)
    bindOptionArrows({ face: () => card.key, enabled: props.keysWork, options: () => options });
  effect(() => {
    if (focused()) return keymap.bind("cmd+enter", props.onApproveKey, { when: "notEditing" });
  });

  return (
    <View testID="home-stack" class="relative w-full max-w-[680px] shrink-0 pb-3.5">
      {UNDER.map(
        (layer) => () =>
          props.behind() >= layer.from ? (
            <View
              class="absolute h-10 rounded-(--radius-panel) corner-squircle bg-surface-popover border-[0.5px] border-line"
              style={layer.style}
            />
          ) : null,
      )}
      <View
        ref={(view: ViewRef) => box.set(view)}
        testID="home-card"
        role="group"
        accessibilityLabel={`${card.name}: ${card.title}`}
        focusable
        class={`min-h-[196px] flex-col px-[22px] pt-[18px] pb-4 rounded-(--radius-panel) corner-squircle bg-surface-popover border-[0.5px] border-line-hair shadow-md ${focused() ? "outline-2 outline-line-focus" : "outline-none"}`}
        onFocusIn={() => focused.set(card.guardrail)}
        onFocusOut={() => focused.set(false)}
      >
        <View class="flex-row items-center gap-[9px]">
          <Who card={card} />
          <Text class="shrink-0 max-w-[60%] text-(--text-body) font-medium text-fg truncate select-none">
            {card.name}
          </Text>
          {card.guardrail ? (
            <View class="shrink-0 flex-row items-center gap-1">
              <Icon name="shield" size="sm" tone="attention" />
              <Text class="text-(--text-label) font-semibold text-status-attention select-none">
                Guardrail
              </Text>
            </View>
          ) : null}
          <Text class="flex-1 text-(--text-body) text-fg-subtle truncate select-none">
            {card.place}
          </Text>
          <Text class="shrink-0 text-(--text-label) text-fg-subtle select-none">{props.time}</Text>
        </View>

        <Text
          testID="home-card-title"
          role="header"
          class="mt-3.5 mb-1 text-(--text-title-lg) leading-[24px] font-semibold text-fg"
        >
          {card.title}
        </Text>
        {card.note ? (
          <Text class="max-w-[560px] line-clamp-6 text-(--text-body-lg) leading-[21px] text-fg-muted">
            {card.note}
          </Text>
        ) : null}
        {card.command ? (
          <View
            accessibilityLabel="Will run"
            class="mt-3 px-3 py-[9px] rounded-(--radius-row) corner-squircle bg-surface-terminal border-[0.5px] border-line-hair"
          >
            <Text class="font-mono text-(--text-body-sm) leading-[18px] text-fg-terminal select-text">
              {card.command}
            </Text>
          </View>
        ) : null}
        {card.source.kind === "operation" ? (
          <View class="mt-2">
            <ApprovalFacts approval={mapOperationApprovalSlice(card.source.approval)} />
          </View>
        ) : null}
        {card.rows ? (
          <View role="group" accessibilityLabel="Options" class="mt-3 -mx-2.5 flex-col gap-0.5">
            {card.answers.map((answer, index) => (
              <AnswerRow
                answer={answer}
                keysWork={props.keysWork}
                ref={(view) => {
                  options[index] = view;
                }}
                onPress={() => props.onAnswer(answer)}
              />
            ))}
          </View>
        ) : null}
        {() =>
          props.problem() ? (
            <Text
              testID="home-card-problem"
              role="status"
              class="mt-2.5 text-(--text-body) leading-[18px] text-danger"
            >
              {props.problem()}
            </Text>
          ) : null
        }

        <View class="flex-1" />
        <View class="pt-[18px] flex-row flex-wrap items-center gap-2">
          {buttons.map((answer, index) => (
            <CapsuleButton
              testID={`home-answer-${answer.key || answer.label.toLowerCase()}`}
              size="lg"
              tone={index === 0 && !asks ? "primary" : "filled"}
              label={answer.label}
              keys={
                card.guardrail && index === 0 && focused()
                  ? "⌘⏎"
                  : props.keysWork()
                    ? answer.key
                    : ""
              }
              ref={(view) => {
                options[index] = view;
              }}
              onPress={() => props.onAnswer(answer)}
            />
          ))}
          {card.answers.length === 0 ? (
            <CapsuleButton
              testID="home-open"
              size="lg"
              tone="primary"
              label="Open"
              onPress={props.onOpen}
            />
          ) : null}
          <View class="flex-1" />
          {() =>
            props.behind() > 0 ? (
              <QuietButton testID="home-later" label="Later" onPress={props.onLater} />
            ) : null
          }
          {card.answers.length > 0 ? (
            <QuietButton testID="home-open" label="Open" onPress={props.onOpen} />
          ) : null}
        </View>
      </View>
    </View>
  );
}
