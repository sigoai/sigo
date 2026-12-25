import { type Accessor, signal, Text, View } from "nsh";

import { HoverCard, ProgressRing } from "../ui/index.ts";
import type { ChatLimits as Limits, ChatLimitWindow } from "./chat-state.ts";
import { limitUpdatedNote, limitWindowNote } from "./chat-words.ts";

/** From here the words and the ring stand out. */
const NEARLY_USED = 80;

/**
 * What the agent used of its limits (`ChatLimits`): words and a ring at the end of the settings
 * row, and a card with every window while the pointer or the keyboard is on it.
 */
export function ChatLimits(props: {
  readonly limits: Accessor<Limits>;
  readonly agentName: Accessor<string>;
  /** Starts with the card open, for fixtures. */
  readonly initialOpen?: boolean;
}) {
  const pointed = signal(props.initialOpen ?? false);
  const focused = signal(false);
  const open = () => pointed() || focused();
  const label = () => {
    const said = props
      .limits()
      .groups.flatMap(({ windows }) =>
        windows.flatMap(({ name, usedPercent }) =>
          usedPercent === null ? [] : [`${name} ${usedPercent}%`],
        ),
      );
    return `Limits: ${said.join(", ") || props.limits().line}`;
  };
  const color = () => {
    if (props.limits().usedUp) return "text-danger";
    return (props.limits().usedPercent ?? 0) >= NEARLY_USED ? "text-fg" : "text-fg-muted";
  };

  return (
    <HoverCard
      open={open()}
      placement="top"
      align="end"
      offset={6}
      openDelay={150}
      closeDelay={100}
      testID="chat-limits-card"
      class="w-[280px] px-4 pt-3 pb-3.5"
      onOpenChange={({ open: next }) => {
        pointed.set(next);
        // Escape and a press outside close the card also while the ring has the keyboard.
        if (!next) focused.set(false);
      }}
      trigger={
        <View
          testID="chat-limits"
          role="button"
          accessible
          focusable
          accessibilityLabel={label()}
          class={`h-[28px] min-w-[28px] shrink-0 flex-row items-center justify-center gap-1.5 rounded-(--radius-capsule) px-[7px] text-(--text-label) hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus cursor-default ${color()} ${open() ? "bg-fill-regular" : ""}`}
          onFocus={() => focused.set(true)}
          onBlur={() => focused.set(false)}
          onPress={() => pointed.set(true)}
        >
          <If when={props.limits().line !== ""}>
            <Text class="tabular-nums select-none">{props.limits().line}</Text>
          </If>
          <If when={props.limits().usedPercent !== null}>
            <ProgressRing
              percent={props.limits().usedPercent ?? 0}
              tone={props.limits().usedUp ? "danger" : "default"}
            />
          </If>
        </View>
      }
    >
      <LimitsCard {...props} />
    </HoverCard>
  );
}

function LimitsCard(props: {
  readonly limits: Accessor<Limits>;
  readonly agentName: Accessor<string>;
}) {
  return (
    <View class="gap-3 text-(--text-body) text-fg-on-popover select-none">
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 font-medium">Limits</Text>
        <Text class="shrink-0 text-(--text-label) text-fg-subtle">
          {limitUpdatedNote(props.limits())}
        </Text>
      </View>
      <Each of={props.limits().groups} key={(group) => group.name}>
        {(group) => (
          <View class="gap-3">
            <If when={group().name !== ""}>
              <Text class="text-(--text-label) text-fg-subtle">{group().name}</Text>
            </If>
            <Each of={group().windows} key={(window) => window.name}>
              {(window) => <LimitWindow window={window} />}
            </Each>
          </View>
        )}
      </Each>
      <If when={props.limits().fromAnother}>
        <Text class="text-(--text-label) text-fg-subtle">
          {`This ${props.agentName()} was started outside Sigo, so it does not report its limits here.`}
        </Text>
      </If>
    </View>
  );
}

function LimitWindow(props: { readonly window: Accessor<ChatLimitWindow> }) {
  const window = props.window;
  const used = () => window().usedPercent;
  const spent = () => (used() ?? 0) >= 100 && !window().paidCredits;
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center gap-2">
        <Text class="shrink-0">{window().name}</Text>
        <Text class="min-w-0 flex-1 text-(--text-label) text-fg-subtle">
          {limitWindowNote(window())}
        </Text>
        <If when={used() !== null}>
          <Text class="shrink-0 tabular-nums">{`${used()}%`}</Text>
        </If>
      </View>
      <View class="h-[4px] overflow-hidden rounded-(--radius-capsule) bg-fill-strong">
        <View
          testID={`chat-limits-bar-${window().name}`}
          class={`h-full rounded-(--radius-capsule) ${spent() ? "bg-danger" : "bg-fg-muted"}`}
          style={{ width: `${Math.min(used() ?? 0, 100)}%` }}
        />
      </View>
    </View>
  );
}
