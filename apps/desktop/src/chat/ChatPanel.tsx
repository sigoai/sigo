import { type Accessor, computed, effect, type ScrollRef, signal, Text, View } from "nsh";

import { CapsuleButton, Icon, type IconName, openLink, Scroll } from "../ui/index.ts";
import type { ChatPanel as Panel, ChatPanelKey, ChatSpan } from "./chat-state.ts";

const ARROWS: Readonly<Record<string, { readonly label: string; readonly icon: IconName }>> = {
  up: { label: "Up", icon: "arrow-up" },
  down: { label: "Down", icon: "arrow-down" },
  left: { label: "Left", icon: "arrow-left" },
  right: { label: "Right", icon: "arrow-right" },
};

/** `ctrl+b` as it stands on a button. */
const keyName = (key: string) => (key === "enter" ? "⏎" : key.replace("+", " "));

export interface ChatPanelProps {
  readonly panel: Accessor<Panel>;
  readonly agentName: Accessor<string>;
  /** It stands in the place of the messages. */
  readonly whole?: boolean;
  readonly title: Accessor<string>;
  readonly text: Accessor<string>;
  /** Why the last key did not go in. */
  readonly problem: Accessor<string>;
  readonly onPress: Accessor<((key: string) => void) | null>;
}

/**
 * What an agent shows and Sigo cannot read as a question (`ChatPanel`, decision 0198): its own
 * screen, live, with a button for each key it takes.
 */
export function ChatPanel(props: ChatPanelProps) {
  // The place of the messages has their left edge.
  const side = props.whole ? "px-5" : "px-[18px]";
  const lines = () => props.panel().screen?.lines ?? [];
  const cursor = () => ({
    line: props.panel().screen?.cursorLine ?? -1,
    column: props.panel().screen?.cursorColumn ?? -1,
  });
  const scroll = signal<ScrollRef | null>(null);
  // An agent asks at the end of its screen.
  const id = computed(() => props.panel().id);
  effect(() => {
    if (id() !== "") scroll()?.scrollToEnd({ animated: false });
  });
  return (
    <View
      testID="chat-panel"
      role="region"
      accessibilityLabel={`${props.agentName()} shows this`}
      class={props.whole ? "min-h-0 w-full max-w-[720px] flex-1 self-center" : "min-w-0"}
    >
      <If when={props.title() !== "" || props.text() !== ""}>
        <View class={`gap-0.5 pt-4 ${side}`}>
          <If when={props.title() !== ""}>
            <Text class="text-(--text-body-xl) leading-[22px] font-semibold text-fg">
              {props.title()}
            </Text>
          </If>
          <If when={props.text() !== ""}>
            <Text class="text-(--text-body) leading-[20px] text-fg-muted">{props.text()}</Text>
          </If>
        </View>
      </If>
      <Scroll
        testID="chat-panel-screen"
        ref={(view) => scroll.set(view)}
        class={props.whole ? "min-h-0 flex-1" : "max-h-[270px]"}
        contentClass={props.whole ? "min-h-full justify-end" : ""}
      >
        <Scroll horizontal contentClass={`pt-4 pb-3 ${side}`}>
          <View accessibilityLabel={`The screen of ${props.agentName()}`} selectable>
            {/* A line of a screen is its place on it. */}
            <Each of={lines()} key="index">
              {(line, index) => (
                <ScreenLine
                  spans={() => line().spans}
                  cursor={() => (cursor().line === index() ? cursor().column : -1)}
                />
              )}
            </Each>
          </View>
        </Scroll>
      </Scroll>
      <If when={props.problem() !== ""}>
        <Text role="status" class="px-[18px] pb-2 text-(--text-body) leading-[20px] text-danger">
          {props.problem()}
        </Text>
      </If>
      <If when={props.panel().link !== "" || props.panel().keys.length > 0}>
        <PanelKeys panel={props.panel} onPress={props.onPress} />
      </If>
    </View>
  );
}

const keyLabel = ({ key, label }: ChatPanelKey) =>
  label === "" ? `Key ${key}` : `${label}, key ${key.replace("+", " ")}`;

function PanelKeys(props: Pick<ChatPanelProps, "panel" | "onPress">) {
  const words = () => props.panel().keys.filter(({ key }) => !ARROWS[key]);
  const arrows = () => props.panel().keys.filter(({ key }) => ARROWS[key]);
  const press = (key: string) => props.onPress()?.(key);
  return (
    <View
      role="toolbar"
      accessibilityLabel="Keys"
      class="flex-row flex-wrap items-center gap-1.5 pl-[18px] pr-3 pb-3"
    >
      <If when={props.panel().link !== ""}>
        <CapsuleButton
          testID="chat-panel-link"
          tone="primary"
          label="Open sign-in page"
          onPress={() => void openLink(props.panel().link, "the sign-in page")}
        />
      </If>
      <Each of={words()} key={({ key }) => key}>
        {(key) => (
          <CapsuleButton
            testID={`chat-panel-key-${key().key}`}
            tone="filled"
            label={key().label || keyName(key().key)}
            keys={key().label === "" ? "" : keyName(key().key)}
            accessibilityLabel={keyLabel(key())}
            disabled={props.onPress() === null}
            onPress={() => press(key().key)}
          />
        )}
      </Each>
      <If when={arrows().length > 0}>
        <View
          role="group"
          accessibilityLabel="Arrow keys"
          class="ml-1.5 flex-row rounded-(--radius-capsule) bg-fill-regular"
        >
          <Each of={arrows()} key={({ key }) => key}>
            {(key) => (
              <View
                testID={`chat-panel-key-${key().key}`}
                role="button"
                accessibilityLabel={ARROWS[key().key]?.label ?? ""}
                class="w-[30px] h-[28px] items-center justify-center rounded-(--radius-capsule) hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
                onPress={() => press(key().key)}
              >
                <Icon name={ARROWS[key().key]?.icon ?? "arrow-up"} size="sm" tone="muted" />
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

const MONO = "shrink-0 whitespace-nowrap font-mono text-(--text-label)";

function ScreenLine(props: {
  readonly spans: Accessor<readonly ChatSpan[]>;
  /** Where the cursor stands in this line; -1 when it is in another one. */
  readonly cursor: Accessor<number>;
}) {
  return (
    <View class="relative h-[18px] flex-row">
      {/* One text for the whole line: a text of its own would lose the spaces at its end. */}
      <Text class={MONO}>
        <Each of={props.spans()} key="index">
          {(span) => (
            <Text class={spanClass(span())} style={spanColors(span())}>
              {span().text}
            </Text>
          )}
        </Each>
      </Text>
      <If when={props.cursor() >= 0}>
        {/* As wide as the text before it, and one cell more. */}
        <View class="absolute left-0 inset-y-0 flex-row" style={{ pointerEvents: "none" }}>
          <Text class={`${MONO} opacity-0 select-none`} accessible={false}>
            {"0".repeat(Math.max(0, props.cursor()))}
          </Text>
          <View class="h-[18px] bg-fg opacity-60">
            <Text class={`${MONO} opacity-0 select-none`} accessible={false}>
              0
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

/** The agent's own colors. What it leaves out is the terminal theme's, in `spanClass`. */
function spanColors({ color, background, inverse }: ChatSpan) {
  const [ink, ground] = inverse ? [background, color] : [color, background];
  return {
    ...(ink !== null && { color: hex(ink) }),
    ...(ground !== null && { backgroundColor: hex(ground) }),
  };
}

function spanClass({ color, background, style, inverse }: ChatSpan): string {
  const { bold, dim, underline } = style;
  const ink = inverse && background === null ? "text-surface-popover" : "";
  const ground = inverse && color === null ? "bg-fg-terminal" : "";
  const faint = dim && color === null && !inverse;
  return [
    ink || (faint ? "text-fg-terminal-dim" : "text-fg-terminal"),
    ground,
    dim && !faint ? "opacity-70" : "",
    bold ? "font-medium" : "",
    underline ? "underline" : "",
  ].join(" ");
}
