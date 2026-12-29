import { type Accessor, computed, Text, View } from "nsh";
import type {
  AccountSnapshot,
  SidebarBotsSliceVm,
  WaitingSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import { NAV_WIDTH } from "../shell/narrow-window.ts";
import { nativeSidebarActions, type SidebarActions } from "../sidebar/sidebar-actions.ts";
import { Icon, type IconName } from "../ui/index.ts";
import { AccountItems } from "./AccountItems.tsx";
import { NavigationItem } from "./NavigationItem.tsx";
import { openPlace } from "./open-place.ts";
import { type Place, PLACE_NAMES, placeInFront, PLACES } from "./places.ts";

export interface NavigationProps {
  readonly waiting?: Accessor<WaitingSliceVm>;
  readonly bots?: Accessor<SidebarBotsSliceVm>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computerNotice: Accessor<boolean>;
  readonly deviceWaiting: Accessor<boolean>;
  /** Replaces native calls in tests and fixtures. */
  readonly actions?: Partial<SidebarActions>;
  readonly skipNativePopup?: boolean;
}

const ICONS = {
  bots: "nav-bots",
  terminals: "nav-terminals",
  workspaces: "nav-workspaces",
} as const satisfies Readonly<Record<Place, IconName>>;

function placeLabel(name: string, count: number): string {
  return count === 0 ? name : `${name}, ${count} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * Three Places at the left edge, always in view, each with the number of what waits there, and the
 * account at the foot (`DeskNavigation.dc.html`, decision 0227). The window controls stand above.
 */
export function Navigation(props: NavigationProps) {
  const actions: SidebarActions = { ...nativeSidebarActions, ...props.actions };
  const place = computed(() => placeInFront(props.webSurface?.()));

  const item = (of: Place) => {
    const count = computed(() => props.waiting?.().counts[of] ?? 0);
    const selected = computed(() => place() === of);
    return (
      <NavigationItem
        testID={`navigation-${of}`}
        label={placeLabel(PLACE_NAMES[of], count())}
        tooltip={PLACE_NAMES[of]}
        selected={selected()}
        onOpen={() =>
          openPlace(
            of,
            { surface: props.webSurface?.(), bots: props.bots?.(), waiting: props.waiting?.() },
            actions,
          )
        }
      >
        <Icon name={ICONS[of]} size="lg" tone={selected() ? "default" : "muted"} />
        {() =>
          count() > 0 ? (
            // The ring around the number is the ground, which cuts it out of the icon.
            <View
              testID={`navigation-${of}-count`}
              class="absolute top-0 left-[25px] h-5 min-w-5 px-1 items-center justify-center rounded-(--radius-capsule) bg-status-attention border-2 border-surface-ground"
              style={{ pointerEvents: "none" }}
            >
              <Text class="text-(--text-caption) font-semibold tabular-nums text-fg-on-danger select-none">
                {() => String(count())}
              </Text>
            </View>
          ) : null
        }
      </NavigationItem>
    );
  };

  return (
    <View
      testID="navigation"
      role="navigation"
      accessibilityLabel="Main"
      class="shrink-0 h-full px-3.5 pt-14 pb-3 flex-col items-center gap-1 bg-surface-ground select-none"
      style={{ width: NAV_WIDTH }}
      desktop={{ windowDrag: true }}
    >
      {PLACES.map(item)}
      <View class="flex-1" />
      <AccountItems
        account={() => props.account?.()}
        bots={() => props.bots?.()}
        computerNotice={props.computerNotice}
        deviceWaiting={props.deviceWaiting}
        actions={actions}
        skipNativePopup={Boolean(props.skipNativePopup)}
      />
    </View>
  );
}
