import { type Accessor, signal, Text, View } from "nsh";

import { HoverCard, ProgressRing } from "../ui/index.ts";
import type { ChatUsageVm } from "./chat-usage.ts";

export interface ChatUsageRingProps {
  readonly usage: Accessor<ChatUsageVm>;
  /** Starts with the card open, for fixtures. */
  readonly initialOpen?: boolean;
}

/**
 * The agent's limits under the composer (decision 0119 section 1): a ring filled to the window that
 * is used the most, and a card with every window while the pointer or the keyboard is on it.
 */
export function ChatUsageRing(props: ChatUsageRingProps) {
  const pointed = signal(props.initialOpen ?? false);
  const focused = signal(false);
  const used = () => Math.max(...props.usage().windows.map((window) => window.usedPercent));
  const label = () =>
    `Usage: ${props
      .usage()
      .windows.map((window) => `${window.short} ${window.usedPercent}%`)
      .join(", ")}`;

  return (
    <HoverCard
      open={pointed() || focused()}
      placement="top"
      align="end"
      offset={6}
      openDelay={150}
      closeDelay={100}
      testID="chat-usage-card"
      class="w-[260px]"
      onOpenChange={({ open }) => {
        pointed.set(open);
        // Escape and a press outside close the card also while the ring has the keyboard.
        if (!open) focused.set(false);
      }}
      trigger={
        <View
          testID="chat-usage-ring"
          role="button"
          accessible
          focusable
          accessibilityLabel={label()}
          class="w-[28px] h-[28px] shrink-0 items-center justify-center rounded-(--radius-capsule) hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
          onFocus={() => focused.set(true)}
          onBlur={() => focused.set(false)}
          onPress={() => pointed.set(true)}
        >
          <ProgressRing percent={used()} tone={used() >= 100 ? "danger" : "muted"} />
        </View>
      }
    >
      <View class="gap-2.5 select-none">
        <View class="flex-row items-center gap-2">
          <Text class="flex-1 text-(--text-label) font-medium text-fg-on-popover">Usage</Text>
          <Text class="text-(--text-caption) text-fg-subtle">{props.usage().updated}</Text>
        </View>
        <Each of={props.usage().windows} key={(window) => window.name}>
          {(window) => (
            <View class="gap-1">
              <View class="flex-row items-center gap-2">
                <Text class="flex-1 text-(--text-label) text-fg-on-popover">{window().name}</Text>
                <Text class="text-(--text-label) text-fg-on-popover tabular-nums">
                  {`${window().usedPercent}%`}
                </Text>
              </View>
              <View class="h-[4px] overflow-hidden rounded-(--radius-capsule) bg-fill-regular">
                <View
                  testID={`chat-usage-bar-${window().short}`}
                  class={
                    window().usedPercent >= 100
                      ? "h-full rounded-(--radius-capsule) bg-danger"
                      : "h-full rounded-(--radius-capsule) bg-fg-muted"
                  }
                  style={{ width: `${window().usedPercent}%` }}
                />
              </View>
              {() => {
                const { resets } = window();
                return resets === null ? null : (
                  <Text class="text-(--text-caption) text-fg-subtle">{resets}</Text>
                );
              }}
            </View>
          )}
        </Each>
      </View>
    </HoverCard>
  );
}
