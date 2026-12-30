// Mobile app shell: narrow Root Tabs stack and the two columns of a wide screen.
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { DetailItem, MobileScreenStack, type MobileStackEntry } from "./mobile-stack.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { ScreenModalOutlet } from "./page-header/screen-modal.tsx";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { EMPTY_DETAIL_HEADER, HIDDEN_SPLIT_ROOT_HEADER } from "./sigo-detail-pages.tsx";
import { sigoStyles as styles } from "./sigo-styles.ts";
import { ListButton } from "./split/list-button.tsx";
import { NothingOpen } from "./split/nothing-open.tsx";
import type { SplitLayout } from "./split/split-layout.ts";
import { SplitShell } from "./split/split-shell.tsx";
import { Callout } from "./ui/index.ts";

export interface MobileShellEntry {
  readonly key: string;
  readonly header: PageHeader;
  readonly isTop: boolean;
}

export type RenderMobileEntry = (
  entry: MobileShellEntry,
  isTop: boolean,
  visible: boolean,
) => ReactNode;

export interface MobileAppShellProps {
  readonly layout: SplitLayout;
  readonly pushFailed: boolean;
  readonly signedIn: boolean;
  readonly home: ReactNode;
  readonly joinOverlay: ReactNode;
  readonly rootTitle: string;
  readonly onDismiss: (key: string) => void;
  readonly entries: readonly MobileShellEntry[];
  readonly renderEntry: RenderMobileEntry;
  /** The terminal that is open. */
  readonly current: TerminalReference | undefined;
}

function PushDecryptBanner() {
  return (
    <View style={styles.alert}>
      <Callout tone="destructive" alert testID="push-decrypt-error">
        Sigo could not read this notification. What needs you is in the list.
      </Callout>
    </View>
  );
}

function NarrowAppShell({
  pushFailed,
  signedIn,
  home,
  joinOverlay,
  rootTitle,
  onDismiss,
  entries,
  renderEntry,
}: MobileAppShellProps) {
  const screens: MobileStackEntry[] = entries.flatMap((entry) => {
    const content = renderEntry(entry, entry.isTop, entry.isTop);
    if (!content) return [];
    return [{ key: entry.key, content, header: entry.header }];
  });
  return (
    <View style={styles.root}>
      <MobileScreenStack
        root={
          <>
            {/* Signed in, the root has no top padding (tab pages own native bars), so the banner pads the status bar. */}
            {pushFailed && (
              <SafeAreaView edges={signedIn ? ["top"] : []}>
                <PushDecryptBanner />
              </SafeAreaView>
            )}
            {home}
          </>
        }
        rootTitle={rootTitle}
        rootSafeArea={!signedIn}
        screens={screens}
        onDismiss={onDismiss}
      />
      {joinOverlay}
    </View>
  );
}

function SplitAppShell({
  layout,
  pushFailed,
  home,
  joinOverlay,
  onDismiss,
  entries,
  renderEntry,
  current,
}: MobileAppShellProps & { readonly layout: SplitLayout & { readonly split: true } }) {
  const colors = useThemeColors();
  const { top, bottom } = useSafeAreaInsets();
  const [listHidden, setListHidden] = useState(false);
  // Without an open page the list is all there is.
  if (listHidden && entries.length === 0) setListHidden(false);
  const page = {
    canvasStyle: { backgroundColor: colors.surfaceCanvas },
    insetStyle: { paddingTop: top, paddingBottom: bottom, paddingLeft: 0, paddingRight: 0 },
    onDismiss,
  };
  return (
    <ScreenStack style={styles.root}>
      <ScreenStackItem
        key="split-root"
        screenId="split-root"
        activityState={2}
        style={StyleSheet.absoluteFill}
        headerConfig={HIDDEN_SPLIT_ROOT_HEADER}
        gestureEnabled={false}
        fullScreenSwipeEnabled={false}
      >
        {/* The top and the bottom belong to the columns: their bars and lists run on under the system's. */}
        <SafeAreaView style={styles.root} edges={["left", "right"]}>
          {pushFailed && (
            <SafeAreaView edges={["top"]}>
              <PushDecryptBanner />
            </SafeAreaView>
          )}
          <SplitShell
            listWidth={layout.sidebarWidth}
            listHidden={listHidden}
            list={home}
            detail={
              // What is open has a stack of its own, so a page over it comes and goes as on the phone.
              <ScreenStack style={styles.screen}>
                {entries.length === 0 && (
                  <DetailItem
                    key="detail-empty"
                    first
                    screen={{
                      key: "detail-empty",
                      header: EMPTY_DETAIL_HEADER,
                      content: <NothingOpen />,
                    }}
                    {...page}
                  />
                )}
                {entries.map((entry, index) => {
                  const content = renderEntry(entry, entry.isTop, entry.isTop);
                  if (!content) return null;
                  const first = index === 0;
                  const header = first
                    ? {
                        ...entry.header,
                        hideBackButton: true,
                        lead: (
                          <ListButton
                            listHidden={listHidden}
                            current={current}
                            onPress={() => setListHidden(!listHidden)}
                          />
                        ),
                      }
                    : entry.header;
                  return (
                    <DetailItem
                      key={entry.key}
                      first={first}
                      screen={{ key: entry.key, header, content }}
                      {...page}
                    />
                  );
                })}
              </ScreenStack>
            }
          />
          {joinOverlay}
        </SafeAreaView>
      </ScreenStackItem>
      <ScreenModalOutlet />
    </ScreenStack>
  );
}

export function MobileAppShell(props: MobileAppShellProps) {
  if (!props.layout.split) return <NarrowAppShell {...props} />;
  return <SplitAppShell {...props} layout={props.layout} />;
}
