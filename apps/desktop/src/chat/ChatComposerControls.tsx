import { type Accessor, signal, Text, View } from "nsh";

import { Icon, Popover } from "../ui/index.ts";
import type { ChatUsageVm } from "./chat-usage.ts";
import { ChatUsageRing } from "./ChatUsageRing.tsx";
import type { CompletionItem, CompletionTrigger } from "./formatters.ts";
import type { AgentConfigOptionVm, ChatDetailMode } from "./types.ts";

export interface ChatCompletionMenuProps {
  readonly trigger: Accessor<CompletionTrigger | null>;
  readonly items: Accessor<readonly CompletionItem[]>;
  readonly selectedIndex: Accessor<number>;
  readonly onSelect: (item: CompletionItem) => void;
}

/** Floating `@` / `/` / `$` completion listbox anchored above the Composer. */
export function ChatCompletionMenu(props: ChatCompletionMenuProps) {
  return (
    <View>
      {() => {
        const trigger = props.trigger();
        const items = props.items();
        if (!trigger || items.length === 0) return null;
        const selectedIdx = Math.min(props.selectedIndex(), items.length - 1);
        const hint =
          trigger.kind === "command"
            ? "Up/Down Select · Enter Run · Tab Complete · Esc Close"
            : "Up/Down Select · Enter Insert · Esc Close";
        return (
          <View
            testID={`chat-completion-menu-${trigger.kind}`}
            role="listbox"
            accessibilityLabel={
              trigger.kind === "mention"
                ? `Files matching ${trigger.query}`
                : trigger.kind === "command"
                  ? "Slash commands"
                  : "Skills"
            }
            class="mx-3 mb-1 rounded-(--radius-card) corner-squircle border border-line bg-surface-popover p-1"
          >
            {items.map((item, idx) => (
              <View
                testID={`chat-completion-item-${idx}`}
                role="option"
                accessibilityLabel={item.label}
                class={
                  idx === selectedIdx
                    ? "h-[32px] flex-row items-center gap-2.5 rounded-(--radius-row) bg-fill-selected px-2 cursor-default"
                    : "h-[32px] flex-row items-center gap-2.5 rounded-(--radius-row) px-2 hover:bg-fill-hover cursor-default"
                }
                onPress={() => props.onSelect(item)}
              >
                {item.kind === "mention" ? <Icon name="file" size="xs" tone="muted" /> : null}
                <Text class="font-mono text-(--text-label) font-medium text-fg">{item.label}</Text>
                <Text class="text-(--text-caption) text-fg-subtle flex-1 truncate">
                  {item.secondary}
                </Text>
                {item.terminal ? <Icon name="terminal" size="xs" tone="subtle" /> : null}
              </View>
            ))}
            <View class="h-[24px] justify-center border-t border-line-hair px-2 mt-1">
              <Text class="text-(--text-caption) text-fg-subtle">{hint}</Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}

export interface ChatComposerSettingsBarProps {
  readonly agentName: Accessor<string>;
  readonly streaming: Accessor<boolean>;
  readonly configOptions: Accessor<readonly AgentConfigOptionVm[]>;
  readonly detailMode: Accessor<ChatDetailMode>;
  readonly uploadingCount: Accessor<number>;
  /** Send was pressed, and the message waits for its images. */
  readonly sendWaiting: Accessor<boolean>;
  /** Null when the agent reported no limits. */
  readonly usage: Accessor<ChatUsageVm | null>;
  readonly initialUsageOpen?: boolean;
  readonly onSelectConfig: (configId: string, value: string) => void;
  readonly onToggleDetailMode: () => void;
  readonly onOpenTerminal: () => void;
}

/**
 * Unframed settings bar beneath the Composer using anchored `Popover` overlays (Decision 0156,
 * never `NSMenu`) for Model / Effort / Permissions so opening selectors never compresses the
 * transcript list.
 */
export function ChatComposerSettingsBar(props: ChatComposerSettingsBarProps) {
  const openConfigId = signal<string | null>(null);

  return (
    <View
      accessibilityLabel={`${props.agentName()} settings`}
      class="h-[28px] flex-row items-center justify-between gap-2 px-1"
    >
      <View class="flex-row items-center gap-0.5">
        <Each of={props.configOptions()} key={(opt) => opt.id}>
          {(opt) => (
            <Popover
              open={openConfigId() === opt().id}
              placement="top"
              align="start"
              size="md"
              testID={`chat-config-menu-${opt().id}`}
              onOpenChange={({ open }) => {
                if (!open && openConfigId() === opt().id) {
                  openConfigId.set(null);
                }
              }}
              trigger={
                <View
                  testID={`chat-config-trigger-${opt().id}`}
                  role="button"
                  accessibilityLabel={`${opt().name}: ${opt().label ?? opt().value}`}
                  class={
                    openConfigId() === opt().id
                      ? "h-[28px] max-w-[160px] flex-row items-center gap-1 rounded-(--radius-capsule) bg-fill-hover px-2 cursor-default"
                      : "h-[28px] max-w-[160px] flex-row items-center gap-1 rounded-(--radius-capsule) px-2 hover:bg-fill-hover cursor-default"
                  }
                  onPress={() => {
                    const id = opt().id;
                    openConfigId.set(openConfigId() === id ? null : id);
                  }}
                >
                  <Text class="text-(--text-label) text-fg-muted truncate">
                    {`${opt().name}: ${opt().label ?? opt().value}`}
                  </Text>
                  <Icon name="chevron-down" size="xs" tone="subtle" />
                </View>
              }
            >
              <View class="w-[260px] gap-1">
                <Text class="px-2 py-0.5 text-(--text-caption) font-medium text-fg-subtle">
                  {opt().name}
                </Text>
                <Each of={opt().choices} key={(choice) => choice.value}>
                  {(choice) => (
                    <View
                      testID={`chat-config-choice-${opt().id}-${choice().value}`}
                      role="menuitemradio"
                      accessibilityLabel={`${choice().name}${choice().value === opt().value ? ", selected" : ""}`}
                      class={
                        choice().value === opt().value
                          ? "gap-0.5 rounded-(--radius-row) bg-fill-selected px-2 py-1.5 cursor-default"
                          : "gap-0.5 rounded-(--radius-row) px-2 py-1.5 hover:bg-fill-hover cursor-default"
                      }
                      onPress={() => {
                        openConfigId.set(null);
                        props.onSelectConfig(opt().id, choice().value);
                      }}
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <Text
                          class={
                            choice().danger
                              ? "text-(--text-body) font-medium text-danger"
                              : "text-(--text-body) font-medium text-fg"
                          }
                        >
                          {choice().name}
                        </Text>
                        {() =>
                          choice().value === opt().value ? (
                            <Icon name="check" size="xs" tone="accent" />
                          ) : null
                        }
                      </View>
                      {() =>
                        choice().description ? (
                          <Text class="text-(--text-caption) text-fg-subtle">
                            {choice().description}
                          </Text>
                        ) : null
                      }
                    </View>
                  )}
                </Each>
                {() => {
                  const more = opt().more;
                  return more ? (
                    <View
                      role="menuitem"
                      accessibilityLabel={more.name}
                      class="border-t border-line-hair mt-1 pt-1.5 px-2 cursor-default"
                      onPress={() => {
                        openConfigId.set(null);
                        props.onOpenTerminal();
                      }}
                    >
                      <Text class="text-(--text-caption) text-fg-muted">{more.name}</Text>
                    </View>
                  ) : null;
                }}
                {() => {
                  const note = opt().note;
                  return note ? (
                    <Text class="px-2 pt-1 text-(--text-caption) text-fg-subtle">
                      {props.streaming()
                        ? `Switches when ${props.agentName()} is idle · ${note}`
                        : note}
                    </Text>
                  ) : null;
                }}
              </View>
            </Popover>
          )}
        </Each>

        <View
          testID="chat-detail-mode-toggle"
          role="button"
          accessibilityLabel={
            props.detailMode() === "detailed"
              ? "Switch to Normal view (Ctrl+O)"
              : "Switch to Detailed view (Ctrl+O)"
          }
          class="h-[28px] flex-row items-center gap-1 rounded-(--radius-capsule) px-2 hover:bg-fill-hover cursor-default"
          onPress={props.onToggleDetailMode}
        >
          <Text class="text-(--text-label) text-fg-subtle">
            {props.detailMode() === "detailed" ? "Detailed" : "Normal"}
          </Text>
        </View>
      </View>

      <View class="flex-row items-center gap-2">
        {() => {
          const count = props.uploadingCount();
          if (count === 0) return null;
          const uploading = `Uploading ${count} ${count === 1 ? "image" : "images"}`;
          return (
            <Text role="status" class="text-(--text-caption) text-fg-subtle">
              {props.sendWaiting() ? `${uploading}. It is sent when that is done.` : uploading}
            </Text>
          );
        }}
        <If when={props.usage()}>
          {(usage) => (
            <ChatUsageRing
              usage={usage}
              {...(props.initialUsageOpen !== undefined && {
                initialOpen: props.initialUsageOpen,
              })}
            />
          )}
        </If>
      </View>
    </View>
  );
}
