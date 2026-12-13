// Mobile app shell: narrow Root Tabs stack and the iPad split sidebar/detail columns.
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { MobileScreenStack, type MobileStackEntry } from "./mobile-stack.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { PageStack } from "./page-header/page-stack.tsx";
import { ScreenModalOutlet } from "./page-header/screen-modal.tsx";
import { HIDDEN_SPLIT_ROOT_HEADER, SIDEBAR_HEADER } from "./sigo-detail-pages.tsx";
import { sigoStyles as styles } from "./sigo-styles.ts";
import type { SplitLayout } from "./split/split-layout.ts";
import { SplitShell } from "./split/split-shell.tsx";
import { Callout } from "./ui/index.ts";
import { ShellKeyboardAvoidingView } from "./ui/infra/keyboard/ShellKeyboardAvoidingView.tsx";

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
  readonly layout: SplitLayout | { readonly split: false };
  readonly pushFailed: boolean;
  readonly signedIn: boolean;
  readonly home: ReactNode;
  readonly joinOverlay: ReactNode;
  readonly rootTitle: string;
  readonly onDismiss: (key: string) => void;
  readonly entries: readonly MobileShellEntry[];
  readonly renderEntry: RenderMobileEntry;
  readonly inlineReply: ReactNode;
  readonly hasInlineReply: boolean;
  readonly emptyDetail: ReactNode;
}

function PushDecryptBanner() {
  return (
    <View style={styles.alert}>
      <Callout tone="destructive" alert testID="push-decrypt-error">
        Unable to decrypt this notification. Check Inbox to view it.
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
  entries,
  renderEntry,
  inlineReply,
  hasInlineReply,
  emptyDetail,
}: MobileAppShellProps & { readonly layout: SplitLayout }) {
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
        {/* No top edge: each column's native bar owns the status bar inset, so its Liquid Glass and scroll edge effect
            extend under the status bar like the phone bars (decision 0126 §6). */}
        <SafeAreaView style={styles.root} edges={["bottom", "left", "right"]}>
          <ShellKeyboardAvoidingView style={styles.screen}>
            {pushFailed && (
              <SafeAreaView edges={["top"]}>
                <PushDecryptBanner />
              </SafeAreaView>
            )}
            <SplitShell
              layout={layout}
              showSidebar
              // Each column has its own pinned native bar (decision 0126 §6), declared here from the first frame and refined
              // by the pages inside through the page header slot, exactly like the phone stack. The sidebar pages add the
              // jump search, the Computer filter, and Settings.
              sidebar={
                <PageStack screenId="sidebar" header={SIDEBAR_HEADER}>
                  {home}
                </PageStack>
              }
              detail={
                <>
                  {entries.map((entry) => {
                    const visible = entry.isTop && !hasInlineReply;
                    const content = renderEntry(entry, entry.isTop, visible);
                    if (!content) return null;
                    return (
                      <View key={entry.key} style={visible ? styles.screen : styles.hidden}>
                        {/* Same description as the phone page; the detail column is a root, so no back button. */}
                        <PageStack
                          screenId={entry.key}
                          header={{ ...entry.header, hideBackButton: true }}
                        >
                          {content}
                        </PageStack>
                      </View>
                    );
                  })}
                  {inlineReply}
                  {!hasInlineReply && emptyDetail}
                </>
              }
            />
            {joinOverlay}
          </ShellKeyboardAvoidingView>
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
