import {
  TrueSheet,
  type PositionChangeEvent,
  type TrueSheetProps,
} from "@lodev09/react-native-true-sheet";
import { useStore } from "@sigo/state/react";
// Feature-owned native bottom sheet (cross-platform TrueSheet 4.0.1).
//
// Usage: feature component calls `const sheet = useSheet<T>()`, renders `<Sheet controller={sheet}>...</Sheet>`,
// and awaits `sheet.present()` at the trigger site. Instance, body, and feature state belong to the feature --
// the body lives directly in the feature's React subtree.
// Presentation order: a `<Sheet>` rendered inside a parent sheet's body stacks above it; unrelated sheets
// ask the currently active sheet to dismiss first and proceed once native dismissal finishes.
//
// No grabber: all sheets in this repo are single-detent (auto or full height).
// TrueSheet imports are allowed only in this file (single base adapter).
import {
  Component,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Platform, View, type ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { useGroupedGround } from "../../foundation/groupedGround.ts";
import { supportsLiquidGlass } from "../../foundation/liquidGlass.ts";
import { useSheetPresence } from "../sheet-presence/sheetPresence.ts";
import { nativeSheetCoversScreen, SHEET_CONTENT_BOTTOM_PX } from "./nativeSheetMetrics.ts";
import {
  SheetContentSlot,
  SheetScopeContext,
  SheetScrollableClaims,
  useSheetScope,
} from "./sheetScope.ts";
import { sessionOf, type SheetController } from "./sheetSession.ts";

/** Height detent: `content` = fit to content; `large` = full height; `two-detent` = half/full screen with grabber (Bot home sheet). */
export type SheetSize = "content" | "large" | "two-detent";
export type SheetSurface = "plain" | "grouped";

export interface SheetProps<T> {
  readonly controller: SheetController<T>;
  readonly children: ReactNode;
  readonly size?: SheetSize;
  /** `grouped`: a gray ground for white cards, as in Settings. In the dark both are the same. */
  readonly surface?: SheetSurface;
  readonly dismissible?: boolean;
  readonly testID?: string;
}

const CONTENT_DETENTS = ["auto" as const];
const LARGE_DETENTS = [1];
const TWO_DETENTS = [0.55, 1];
/** The grabber of the system ends 10pt under the edge on iOS and 20 on Android; the header stands about 8 under it. */
const GRABBER_ROOM = { ios: 8, android: 16 } as const;
const LARGE_CONTENT_STYLE = { flex: 1 } as const;
/** On a wide screen a sheet stands in the middle (rule T12). A phone gives it the whole width. */
const MAX_WIDTH = 560;
const HEADER_OPTIONS = { position: "absolute" } as const;
const FOOTER_OPTIONS = { position: "absolute", avoidKeyboard: true } as const;
const SCROLLABLE_OPTIONS = { topScrollEdgeEffect: "soft" } as const;

const PRESENT_TRIES = 20;
const PRESENT_RETRY_MS = 100;

/**
 * iOS refuses a sheet while a full page still covers the screen that the sheet belongs to. Once that page starts to
 * close, the native sheet waits for the end by itself, so the tries only have to last until then.
 * shortcut: gives up after 2 s, listen for the end of the page's transition if a page ever takes longer to start.
 */
async function presentNative(
  ref: RefObject<TrueSheet | null>,
  tries: number = PRESENT_TRIES,
): Promise<void> {
  const sheet = ref.current;
  if (sheet === null) throw new Error("Sheet native view is not mounted");
  try {
    await sheet.present();
  } catch (error) {
    if (tries <= 1) throw error;
    await new Promise((resolve) => setTimeout(resolve, PRESENT_RETRY_MS));
    await presentNative(ref, tries - 1);
  }
}

export function Sheet<T>({
  controller,
  children,
  size = "content",
  surface = "plain",
  dismissible = true,
  testID,
}: SheetProps<T>) {
  const session = sessionOf(controller);
  const parent = useSheetScope();
  const presence = useSheetPresence();
  const parentId = parent?.id ?? null;
  const id = useId();
  const sheetRef = useRef<TrueSheet>(null);
  const [host] = useState(() => ({}));
  const [scrollables] = useState(() => new SheetScrollableClaims());
  const [headerSlot] = useState(() => new SheetContentSlot());
  const [footerSlot] = useState(() => new SheetContentSlot());
  const footer = useStore(footerSlot.store, ({ content }) => content);
  const scrollableRef = useStore(scrollables.store, ({ ref }) => ref);
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const grouped = useGroupedGround();
  const presentation = useStore(session.store, ({ presentations }) => presentations);

  useEffect(
    () =>
      session.attach({
        id,
        parentId,
        presence,
        host,
        driver: {
          present: () => presentNative(sheetRef),
          dismiss: async () => {
            await sheetRef.current?.dismiss();
          },
        },
      }),
    [session, id, parentId, presence, host],
  );

  const handlePosition = (event: PositionChangeEvent) => {
    session.nativePosition(host, nativeSheetCoversScreen(event.nativeEvent.position, insets.top));
  };

  const handleBoundaryError = () => {
    controller.cancel();
  };

  const scope = {
    id,
    cancel: controller.cancel,
    grabberRoom:
      size === "two-detent" ? GRABBER_ROOM[Platform.OS === "android" ? "android" : "ios"] : 0,
    expand: () => {
      if (size !== "two-detent") return;
      // A sheet that is being closed has no height to change.
      sheetRef.current?.resize(TWO_DETENTS.length - 1).catch(() => undefined);
    },
    claimScrollable: scrollables.claim,
    publishHeader: headerSlot.publish,
    publishFooter: footerSlot.publish,
  };
  // The ground of rule T9: over a dimmed dark page the ground of the page would not be seen to end. A sheet that fills the
  // screen is a page itself.
  const ground =
    surface === "grouped"
      ? grouped
      : size === "content"
        ? colors.surfaceModal
        : colors.surfaceCanvas;
  const headerBackground = supportsLiquidGlass(Platform) ? "transparent" : ground;

  const detents =
    size === "two-detent" ? TWO_DETENTS : size === "large" ? LARGE_DETENTS : CONTENT_DETENTS;
  const fullHeight = size === "large" || size === "two-detent";

  return (
    <TrueSheet
      ref={sheetRef}
      testID={testID}
      dismissible={dismissible}
      detents={detents}
      maxContentWidth={MAX_WIDTH}
      style={fullHeight ? LARGE_CONTENT_STYLE : undefined}
      scrollableRef={scrollableRef as NonNullable<TrueSheetProps["scrollableRef"]>}
      scrollableOptions={SCROLLABLE_OPTIONS}
      header={
        <SheetScopeContext value={scope}>
          <SheetHeaderOutlet slot={headerSlot} background={headerBackground} />
        </SheetScopeContext>
      }
      headerOptions={HEADER_OPTIONS}
      {...(footer != null && {
        footer: (
          <SheetScopeContext value={scope}>
            <SheetBodyBoundary key={presentation} onCaught={handleBoundaryError}>
              {footer}
            </SheetBodyBoundary>
          </SheetScopeContext>
        ),
        footerOptions: FOOTER_OPTIONS,
        // The footer reaches under the home indicator, where the content would show through.
        footerStyle: { backgroundColor: ground },
      })}
      grabber={size === "two-detent"}
      {...(Platform.OS === "android" && { backgroundColor: ground })}
      backgroundStyle={{ backgroundColor: ground }}
      onDidPresent={() => session.nativeDidPresent(host)}
      onWillDismiss={() => session.nativeWillDismiss(host)}
      onDidDismiss={() => session.nativeDidDismiss(host)}
      onPositionChange={handlePosition}
    >
      <SheetScopeContext value={scope}>
        <SheetBodyBoundary key={presentation} onCaught={handleBoundaryError}>
          <View
            style={[
              { backgroundColor: ground },
              fullHeight ? LARGE_CONTENT_STYLE : { paddingBottom: SHEET_CONTENT_BOTTOM_PX },
            ]}
          >
            {children}
          </View>
        </SheetBodyBoundary>
      </SheetScopeContext>
    </TrueSheet>
  );
}

/** Render-time error boundary: closes this sheet (settled as cancelled) without crashing the host screen. */
class SheetBodyBoundary extends Component<
  { readonly children: ReactNode; readonly onCaught: () => void },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(): void {
    this.props.onCaught();
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** Top bar outlet inside the native header slot: subscribes only to the header slot. */
function SheetHeaderOutlet({
  slot,
  background,
}: {
  readonly slot: SheetContentSlot;
  readonly background: ColorValue;
}) {
  const header = useStore(slot.store, ({ content }) => content);
  if (header == null) return null;
  return <View style={{ backgroundColor: background }}>{header}</View>;
}
