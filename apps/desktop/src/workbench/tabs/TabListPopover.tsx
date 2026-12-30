import { type Accessor, computed, signal, Text, View } from "nsh";
import { Button as NshButton, Input } from "nsh/base";
import type { TabItemSliceVm } from "sigo-native";

import {
  AGENT_STATE_WORDS,
  AgentMark,
  FoldTail,
  Icon,
  Popover,
  Scroll,
  StateMark,
  Tooltip,
} from "../../ui/index.ts";
import { filterTabs, tabListSummary, tabMark } from "./tab-strip-model.ts";

export interface TabListPopoverProps {
  readonly tabs: Accessor<readonly TabItemSliceVm[]>;
  readonly spaceName: Accessor<string>;
  readonly onSelect: (tabId: string) => void;
  readonly onClose: (tabId: string) => void;
}

/**
 * Searchable popover listing every tab in the active Space, anchored to the overflow button on
 * `TabStrip`. Lets the user jump to any tab or close background tabs directly.
 */
export function TabListPopover(props: TabListPopoverProps) {
  const open = signal(false);
  const query = signal("");
  const highlighted = signal(0);

  const summary = computed(() => tabListSummary(props.tabs()));
  const filtered = computed(() => filterTabs(props.tabs(), query()));
  const activeIndex = computed(() => {
    const items = filtered();
    if (items.length === 0) return -1;
    return Math.min(Math.max(highlighted(), 0), items.length - 1);
  });

  const setOpen = (next: boolean) => {
    open.set(next);
    if (!next) {
      query.set("");
      highlighted.set(0);
    }
  };

  const choose = (tabId: string) => {
    setOpen(false);
    props.onSelect(tabId);
  };

  const handleKeyPress = (key: string) => {
    const items = filtered();
    if (key === "Escape") {
      if (query().length > 0) {
        query.set("");
        highlighted.set(0);
      } else {
        setOpen(false);
      }
      return;
    }
    if (items.length === 0) return;
    if (key === "ArrowDown") {
      highlighted.set((activeIndex() + 1) % items.length);
    } else if (key === "ArrowUp") {
      highlighted.set((activeIndex() - 1 + items.length) % items.length);
    } else if (key === "Enter") {
      const target = items[activeIndex()];
      if (target) choose(target.id);
    }
  };

  return (
    <Popover
      open={open()}
      placement="bottom"
      align="end"
      offset={6}
      size="sm"
      class="w-[300px] p-1"
      testID="tab-list-popover-host"
      onOpenChange={(event) => setOpen(event.open)}
      trigger={
        <NshButton
          testID="tab-more"
          class={`h-7 px-2 flex-row items-center gap-[5px] rounded-(--radius-row) corner-squircle cursor-default focus-visible:outline-2 focus-visible:outline-line-focus ${open() ? "bg-fill-selected" : "hover:bg-fill-hover"}`}
          accessibilityLabel={summary().label}
          accessibilityState={{ expanded: open() }}
          tooltip={<Tooltip placement="bottom">{summary().label}</Tooltip>}
          hasPopup
        >
          {() =>
            summary().needs + summary().working > 0 ? (
              <FoldTail size="sm" needs={summary().needs} working={summary().working} />
            ) : null
          }
          <Text class="text-(--text-label) font-medium tabular-nums text-fg-muted">
            {props.tabs().length}
          </Text>
          <Icon name="chevron-down" size="xs" tone="muted" />
        </NshButton>
      }
    >
      <View
        testID="tab-list-popover"
        role="region"
        accessibilityLabel={`All tabs of ${props.spaceName()}`}
        class="flex-col gap-1 select-none"
      >
        <View class="h-7 px-2 flex-row items-center gap-1.5 rounded-(--radius-inner) corner-squircle bg-surface-ground border border-line-hair">
          <Icon name="search" size="xs" tone="subtle" />
          <Input
            testID="tab-list-search"
            value={query()}
            placeholder="Search tabs..."
            accessibilityLabel="Search tabs"
            autoFocus
            class="min-w-0 flex-1 text-(--text-label) text-fg placeholder:text-fg-subtle"
            onChange={({ value }: { value: string }) => {
              query.set(value);
              highlighted.set(0);
            }}
            onKeyPress={({ key }: { key: string }) => handleKeyPress(key)}
          />
          {() =>
            query().length > 0 ? (
              <NshButton
                testID="tab-list-search-clear"
                class="w-4 h-4 items-center justify-center rounded-(--radius-inner) hover:bg-fill-hover cursor-default"
                accessibilityLabel="Clear search"
                onPress={() => {
                  query.set("");
                  highlighted.set(0);
                }}
              >
                <Icon name="x" size="xs" tone="subtle" />
              </NshButton>
            ) : null
          }
        </View>
        {() =>
          filtered().length === 0 ? (
            <Text
              testID="tab-list-empty"
              class="px-2 py-3 text-center text-(--text-label) text-fg-subtle select-none"
            >
              No matching tabs
            </Text>
          ) : (
            <Scroll class="max-h-[320px]" contentClass="flex-col gap-0.5 py-0.5">
              <Each of={filtered()} key={(tab) => tab.id}>
                {(tab, index) => {
                  const mark = computed(() => tabMark(tab()));
                  const isHighlighted = computed(() => index() === activeIndex());
                  const rowLabel = computed(() => {
                    const state = mark();
                    return state
                      ? `${tab().title}, ${AGENT_STATE_WORDS[state].toLowerCase()}`
                      : tab().title;
                  });
                  return (
                    <View
                      testID={`tab-list-row-${tab().id}`}
                      class={`group h-7 flex-row items-center rounded-(--radius-inner) corner-squircle ${tab().active ? "bg-fill-selected" : isHighlighted() ? "bg-fill-hover" : "hover:bg-fill-hover"}`}
                    >
                      <NshButton
                        testID={`tab-list-item-${tab().id}`}
                        class="h-full min-w-0 flex-1 pl-2 pr-1 flex-row items-center gap-2 cursor-default focus-visible:outline-2 focus-visible:outline-line-focus"
                        accessibilityLabel={rowLabel()}
                        onPress={() => choose(tab().id)}
                      >
                        <AgentMark
                          agent={tab().program.programKey ?? null}
                          fallback={tab().program.isAgent ? "agent" : "shell"}
                          size="sm"
                        />
                        <Text
                          class={`min-w-0 flex-1 truncate text-(--text-label) ${tab().active || tab().unread || mark() === "needs" ? "font-medium text-fg" : "text-fg-muted group-hover:text-fg"}`}
                        >
                          {tab().title}
                        </Text>
                        {() => {
                          const state = mark();
                          return state ? (
                            <StateMark
                              testID={`tab-list-mark-${tab().id}`}
                              state={state}
                              labelled
                            />
                          ) : null;
                        }}
                      </NshButton>
                      <NshButton
                        testID={`tab-list-close-${tab().id}`}
                        class="mr-1 w-5 h-5 shrink-0 items-center justify-center rounded-(--radius-inner) corner-squircle cursor-default hover:bg-fill-strong focus-visible:outline-2 focus-visible:outline-line-focus"
                        accessibilityLabel={`Close ${tab().title}`}
                        tooltip={<Tooltip placement="bottom">Close</Tooltip>}
                        onPress={() => props.onClose(tab().id)}
                      >
                        <Icon name="x" size="xs" tone="subtle" />
                      </NshButton>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          )
        }
      </View>
    </Popover>
  );
}
