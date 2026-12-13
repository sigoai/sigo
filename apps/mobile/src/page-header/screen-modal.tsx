// Native modal presentation host for `react-native-screens` ScreenStack (decision 0126).
// Presenting modal screens as `ScreenStackItem`s on the root `ScreenStack` avoids nesting
// `ScreenStack` inside React Native's `<Modal>`, where both `RCTFabricModalHostViewController`
// and `RNSScreenView` attach competing `RCTSurfaceTouchHandler`s on iOS Fabric and break Pressable taps.
import { createStore, type ManagedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { BackHandler, StyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { ScreenStackItem, type ScreenStackHeaderConfigProps } from "react-native-screens";

import { useMobilePlatform } from "../platform/theme/themeState.ts";

export type ScreenModalPresentation = "pageSheet" | "fullScreenModal";

export interface ScreenModalProps {
  /** Stable native screenId for the modal `ScreenStackItem`. */
  readonly screenId: string;
  /** iOS `pageSheet` (swipe-down card) or `fullScreenModal` (Android always presents full screen). */
  readonly presentation: ScreenModalPresentation;
  /** Optional native header on the modal item itself; defaults to hidden when children own a `ScreenStack`. */
  readonly headerConfig?: ScreenStackHeaderConfigProps | undefined;
  readonly contentStyle?: StyleProp<ViewStyle> | undefined;
  /** Enables interactive swipe-down dismissal on iOS. */
  readonly gestureEnabled?: boolean | undefined;
  /** Called when the modal is dismissed natively (iOS swipe-down or Android hardware back). */
  readonly onDismiss: () => void;
  /**
   * Optional Android hardware back handler invoked before `onDismiss`. Return `true` to consume the press
   * (for example, popping an inner Settings subpage) without closing the modal.
   */
  readonly onHardwareBack?: (() => boolean) | undefined;
  readonly children: ReactNode;
}

interface ScreenModalEntry {
  readonly screenId: string;
  readonly presentation: ScreenModalPresentation;
  readonly headerConfig: ScreenStackHeaderConfigProps;
  readonly contentStyle: StyleProp<ViewStyle> | undefined;
  readonly gestureEnabled: boolean;
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}

interface ScreenModalState {
  readonly entries: readonly ScreenModalEntry[];
}

type ScreenModalStore = ManagedStore<ScreenModalState>;

function createModalStore(): ScreenModalStore {
  return createStore<ScreenModalState>(() => ({ entries: [] }));
}

function upsertModalEntry(store: ScreenModalStore, entry: ScreenModalEntry): void {
  store.setState(({ entries }) => {
    const index = entries.findIndex((item) => item.screenId === entry.screenId);
    if (index === -1) return { entries: [...entries, entry] };
    const next = [...entries];
    next[index] = entry;
    return { entries: next };
  });
}

function removeModalEntry(store: ScreenModalStore, screenId: string): void {
  store.setState(({ entries }) => {
    const next = entries.filter((item) => item.screenId !== screenId);
    return next.length === entries.length ? { entries } : { entries: next };
  });
}

const ScreenModalHostContext = createContext<ScreenModalStore | undefined>(undefined);
const EMPTY_MODAL_STORE = createModalStore();
const HIDDEN_MODAL_HEADER: ScreenStackHeaderConfigProps = { hidden: true };

/** Provides an isolated native modal registry for one root `ScreenStack` tree. */
export function ScreenModalHostProvider({ children }: { readonly children: ReactNode }) {
  const [store] = useState(createModalStore);
  useEffect(() => () => store.dispose(), [store]);
  return <ScreenModalHostContext value={store}>{children}</ScreenModalHostContext>;
}

function ModalStackItem({
  entry,
  platform,
}: {
  readonly entry: ScreenModalEntry;
  readonly platform: "ios" | "android";
}) {
  const stackPresentation =
    platform === "ios" && entry.presentation === "pageSheet" ? "pageSheet" : "fullScreenModal";
  return (
    <ScreenStackItem
      screenId={entry.screenId}
      activityState={2}
      style={StyleSheet.absoluteFill}
      headerConfig={entry.headerConfig}
      {...(entry.contentStyle !== undefined && { contentStyle: entry.contentStyle })}
      stackPresentation={stackPresentation}
      stackAnimation="default"
      gestureEnabled={platform === "ios" ? entry.gestureEnabled : false}
      fullScreenSwipeEnabled={false}
      onDismissed={entry.onDismiss}
    >
      {entry.children}
    </ScreenStackItem>
  );
}

/** Trailing child of the root `ScreenStack`: mounts all active `ScreenModal` items natively. */
export function ScreenModalOutlet() {
  const store = useContext(ScreenModalHostContext);
  const platform = useMobilePlatform();
  const entries = useStore(store ?? EMPTY_MODAL_STORE, (state) => state.entries);
  return (
    <>
      {entries.map((entry) => (
        <ModalStackItem key={entry.screenId} entry={entry} platform={platform} />
      ))}
    </>
  );
}

/**
 * Native modal screen mounted into the root `ScreenStack` via `ScreenModalOutlet`.
 * When rendered standalone without a `ScreenModalHostProvider` (unit tests), renders the modal
 * `ScreenStackItem` inline so tests can inspect its presentation, header, and dismissal callbacks directly.
 */
export function ScreenModal({
  screenId,
  presentation,
  headerConfig = HIDDEN_MODAL_HEADER,
  contentStyle,
  gestureEnabled = presentation === "pageSheet",
  onDismiss,
  onHardwareBack,
  children,
}: ScreenModalProps) {
  const store = useContext(ScreenModalHostContext);
  const platform = useMobilePlatform();

  useEffect(() => {
    if (platform !== "android") return;
    // LIFO registration ensures an open modal intercepts hardware Back ahead of the underlying shell stack.
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (onHardwareBack?.()) return true;
      onDismiss();
      return true;
    });
    return () => subscription.remove();
  }, [platform, onDismiss, onHardwareBack]);

  useLayoutEffect(() => {
    if (!store) return;
    upsertModalEntry(store, {
      screenId,
      presentation,
      headerConfig,
      contentStyle,
      gestureEnabled,
      onDismiss,
      children,
    });
  }, [
    store,
    screenId,
    presentation,
    headerConfig,
    contentStyle,
    gestureEnabled,
    onDismiss,
    children,
  ]);

  useLayoutEffect(() => {
    if (!store) return;
    return () => {
      removeModalEntry(store, screenId);
    };
  }, [store, screenId]);

  if (store) return null;

  return (
    <ModalStackItem
      entry={{
        screenId,
        presentation,
        headerConfig,
        contentStyle,
        gestureEnabled,
        onDismiss,
        children,
      }}
      platform={platform}
    />
  );
}
