import { type Accessor, computed, Text, View } from "nsh";
import type { SidebarBotsSliceVm } from "sigo-native";

import { Icon } from "../ui/index.ts";

export interface SidebarExplainersEntryProps {
  readonly slice: Accessor<SidebarBotsSliceVm>;
  readonly activeRoute?: Accessor<string>;
  readonly onOpenExplainers: () => void;
}

/**
 * Conditional single-row `Explainers` sidebar entry (`DeskShell.dc.html`, Decision 0146 / 0149,
 * `SIGO-1106`).
 *
 * Hidden until the embedded Web SPA reports ready and available over `sigo.desktop_bridge.v1`.
 */
export function SidebarExplainersEntry(props: SidebarExplainersEntryProps) {
  const isActive = computed(() => {
    const route = props.activeRoute?.() ?? "";
    return route.startsWith("/?explainers");
  });

  return (
    <>
      {() => {
        const s = props.slice();
        if (!s.explainerEntryVisible) return null;
        const label = s.hasExplainerUnread ? "Explainers (unread)" : "Explainers";
        return (
          <View
            testID="sidebar-explainers-entry"
            role="button"
            accessibilityLabel={label}
            class={
              isActive()
                ? "mx-1 h-[30px] px-2 flex-row items-center gap-2 bg-fill-selected rounded-(--radius-row) corner-squircle cursor-default select-none"
                : "mx-1 h-[30px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            }
            onPress={props.onOpenExplainers}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                props.onOpenExplainers();
              }
            }}
          >
            <View class="w-[18px] shrink-0 items-center justify-center">
              <Icon name="book-open" size="sm" tone="muted" />
            </View>
            <Text class="flex-1 text-(--text-body) font-semibold text-fg select-none">
              Explainers
            </Text>
            {() =>
              props.slice().hasExplainerUnread ? (
                <View
                  testID="sidebar-explainers-unread-dot"
                  accessibilityLabel="Unread Explainers"
                  class="w-[6px] h-[6px] shrink-0 rounded-(--radius-capsule) bg-accent"
                />
              ) : null
            }
          </View>
        );
      }}
    </>
  );
}
