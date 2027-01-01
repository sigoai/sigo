import { type Accessor, computed, signal, Text, View, type ViewRef } from "nsh";
import { Button as NshButton } from "nsh/base";

import { AgentMark, Icon, StateMark, Tooltip } from "../ui/index.ts";
import { CARD_WIDTH, type OverviewCard, splitHit } from "./pane-overview-model.ts";

/** A key that acts at once, as it is written on the keyboard. */
export function KeyBadge(props: { readonly label: string; readonly testID: string }) {
  return (
    <View
      testID={props.testID}
      class="h-[18px] min-w-[18px] shrink-0 px-1 items-center justify-center rounded-(--radius-inner) corner-squircle bg-fill-regular"
    >
      <Text class="text-(--text-label) font-semibold text-fg">{props.label}</Text>
    </View>
  );
}

/** Text with the part that the search found marked in it. */
function Found(props: {
  readonly text: string;
  readonly query: string;
  readonly class: string;
  readonly testID: string;
}) {
  const parts = computed(() => splitHit(props.text, props.query));
  return (
    <Text testID={props.testID} class={props.class}>
      {() => parts()[0]}
      <Text class="bg-fill-strong text-fg">{() => parts()[1]}</Text>
      {() => parts()[2]}
    </Text>
  );
}

export interface PaneCardProps {
  readonly card: Accessor<OverviewCard>;
  readonly query: Accessor<string>;
  /** The key that goes to it, while letters are keys. */
  readonly letter: Accessor<string | null>;
  readonly chosen: Accessor<boolean>;
  readonly online: Accessor<boolean>;
  readonly onRef: (view: ViewRef | null) => void;
  readonly onPress: () => void;
  readonly onClose: () => void;
}

/** One pane of the Pane overview (`DeskPaneOverview.dc.html`): what a person knows it by. */
export function PaneCard(props: PaneCardProps) {
  const hovered = signal(false);
  const id = props.card().paneId;
  const label = computed(() => {
    const { title, meta, words } = props.card();
    return [title, meta, words?.text].filter(Boolean).join(", ");
  });
  const wordsClass = () => {
    const kind = props.card().words?.kind;
    if (kind === "output") return "line-clamp-1 font-mono text-(--text-caption) text-fg-muted";
    const color = !props.online()
      ? "text-fg-subtle"
      : kind === "question"
        ? "text-fg"
        : "text-fg-muted";
    return `line-clamp-2 text-(--text-label) leading-[16px] ${color}`;
  };
  return (
    <View
      ref={props.onRef}
      testID={`overview-card-${id}`}
      role="option"
      focusable={false}
      accessibilityLabel={label()}
      accessibilityState={{ selected: props.chosen() }}
      class={`relative h-[120px] shrink-0 p-3 flex-row items-start gap-2 rounded-(--radius-card) corner-squircle bg-surface-popover shadow-md cursor-default select-none ${
        props.chosen()
          ? "outline-2 -outline-offset-2 outline-line-focus"
          : "outline-[0.5px] outline-line"
      }`}
      style={{ width: CARD_WIDTH }}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onPress}
    >
      <View class="w-4 h-[18px] shrink-0 items-center justify-center">
        {() =>
          props.card().kind === "file" ? (
            <Icon name="file-code" size="md" tone="muted" />
          ) : (
            <AgentMark
              agent={props.card().programKey}
              fallback={props.card().kind === "agent" ? "agent" : "shell"}
              size="md"
            />
          )
        }
      </View>
      <View class="min-w-0 flex-1 flex-col">
        <View class="flex-row items-start gap-2">
          <Found
            testID={`overview-title-${id}`}
            text={props.card().title}
            query={props.query()}
            class={`line-clamp-2 min-w-0 flex-1 text-(--text-body) leading-[18px] font-semibold ${props.online() ? "text-fg" : "text-fg-subtle"}`}
          />
          {() => {
            const letter = props.letter();
            return letter ? <KeyBadge testID={`overview-key-${id}`} label={letter} /> : null;
          }}
        </View>
        {() =>
          props.card().meta || props.card().mark ? (
            <View class="mt-0.5 h-4 flex-row items-center gap-1.5">
              {() => {
                const { mark } = props.card();
                return mark ? <StateMark state={mark} labelled /> : null;
              }}
              <Found
                testID={`overview-meta-${id}`}
                text={props.card().meta}
                query={props.query()}
                class="line-clamp-1 min-w-0 flex-1 text-(--text-label) leading-[16px] text-fg-subtle"
              />
            </View>
          ) : null
        }
        {/* The words come a moment later, into their own place, so no card moves. */}
        <View class="mt-2">
          <Found
            testID={`overview-words-${id}`}
            text={props.card().words?.text ?? ""}
            query={props.query()}
            class={wordsClass()}
          />
        </View>
      </View>
      {() =>
        hovered() ? (
          // It lies over the end of the title, which so keeps its lines under the pointer.
          <View
            class="absolute top-3 pl-1 bg-surface-popover"
            style={{ right: props.letter() ? 38 : 12 }}
          >
            <NshButton
              testID={`overview-close-${id}`}
              focusable={false}
              class="w-[18px] h-[18px] items-center justify-center rounded-(--radius-inner) corner-squircle cursor-default bg-fill-regular hover:bg-fill-strong"
              accessibilityLabel={`Close ${props.card().title}`}
              tooltip={<Tooltip placement="bottom">Close pane</Tooltip>}
              onPress={props.onClose}
            >
              <Icon name="x" size="xs" tone="muted" />
            </NshButton>
          </View>
        ) : null
      }
    </View>
  );
}
