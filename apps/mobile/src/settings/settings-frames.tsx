// The three frames around the pages of Settings (board IOSSettings, decision 0236): one sheet on iPhone, pages of their
// own on Android, and from 740 wide the window of Desktop.
import { useState, type ReactNode } from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { ScreenModal } from "../page-header/screen-modal.tsx";
import { useElevations } from "../platform/theme/elevation.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  FormScrollView,
  Icon,
  PersonMark,
  Sheet,
  SheetScrollView,
  type SheetController,
} from "../ui/index.ts";
import { VersionText, type SettingsAccount } from "./account-pages.tsx";
import { PageIcon } from "./settings-icons.tsx";
import {
  LISTED_PAGES,
  PAGE_TITLE,
  pagePath,
  parentPage,
  scrollsItself,
  type SettingsPage,
} from "./settings-page.ts";
import { PersonText } from "./settings-parts.tsx";

interface FrameProps {
  readonly page: SettingsPage;
  readonly onPage: (page: SettingsPage) => void;
  readonly onClose: () => void;
  readonly children: (page: SettingsPage) => ReactNode;
}

const HEAD_HEIGHT = 72;
const BODY_FOOT = 8;

/** Title at the left, one round button to close, and one to go back when there is a page behind this one. */
function PageHead({
  title,
  backTo,
  onBack,
  onClose,
}: {
  readonly title: string;
  readonly backTo: string | undefined;
  readonly onBack: () => void;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      className={`flex-row items-center gap-3 pb-2.5 pr-4 pt-[18px] ${backTo === undefined ? "pl-5" : "pl-4"}`}
      style={{ height: HEAD_HEIGHT }}
    >
      {backTo !== undefined && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Back to ${backTo}`}
          onPress={onBack}
          testID="settings-back"
          className="size-11 items-center justify-center rounded-full bg-fill-strong active:opacity-70"
        >
          <Icon accessible={false} name="chevron-back" size={18} color={colors.fg} />
        </Pressable>
      )}
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        // The bar has one height, so its title grows as far as that lets it.
        maxFontSizeMultiplier={1.4}
        className="min-w-0 flex-1 text-headline font-bold text-fg"
      >
        {title}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={onClose}
        testID="settings-close"
        className="size-11 items-center justify-center rounded-full bg-fill-strong active:opacity-70"
      >
        <Icon accessible={false} name="close" size={16} color={colors.fgMuted} />
      </Pressable>
    </View>
  );
}

/** What stands in the sheet, as tall as its page and never lower than the first page, so no page makes it jump down. */
export function SettingsSheetBody({
  page,
  onPage,
  onClose,
  bodyHeight,
  children,
}: FrameProps & {
  /** The most that a page can be tall before it scrolls. */
  readonly bodyHeight: number;
}) {
  const [firstHeight, setFirstHeight] = useState(0);
  const parent = parentPage(page);
  return (
    <View
      testID={`settings-page-${page}`}
      onLayout={({ nativeEvent }) => {
        if (page === "open") setFirstHeight(nativeEvent.layout.height);
      }}
      style={page === "open" ? undefined : { minHeight: firstHeight }}
    >
      <View
        accessible={false}
        className="absolute left-1/2 top-1.5 -ml-[18px] h-[5px] w-9 rounded-full bg-fill-key-active"
      />
      <PageHead
        title={PAGE_TITLE[page]}
        backTo={parent && PAGE_TITLE[parent]}
        onBack={() => parent && onPage(parent)}
        onClose={onClose}
      />
      {scrollsItself(page) ? (
        <View style={{ height: bodyHeight }}>{children(page)}</View>
      ) : (
        <SheetScrollView key={page} style={{ maxHeight: bodyHeight }}>
          {children(page)}
        </SheetScrollView>
      )}
    </View>
  );
}

export function SettingsSheet({
  controller,
  ...body
}: FrameProps & { readonly controller: SheetController<() => void> }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return (
    <Sheet controller={controller} testID="settings">
      <SettingsSheetBody
        {...body}
        bodyHeight={height - insets.top - insets.bottom - HEAD_HEIGHT - BODY_FOOT}
      />
    </Sheet>
  );
}

/** Android: every page is a page of its own under the small top app bar, and Back leaves them one by one. */
export function SettingsPages({ page, onPage, onClose, children }: FrameProps) {
  const colors = useThemeColors();
  const ground = { backgroundColor: colors.surfaceGrouped };
  function back() {
    const parent = parentPage(page);
    if (parent === undefined) onClose();
    else onPage(parent);
    return true;
  }
  return (
    <ScreenModal
      screenId="settings-modal"
      presentation="fullScreenModal"
      contentStyle={ground}
      onDismiss={onClose}
      onHardwareBack={back}
    >
      <ScreenStack style={styles.fill}>
        {pagePath(page).map((entry) => (
          <ScreenStackItem
            key={entry}
            screenId={`settings-${entry}`}
            activityState={2}
            style={StyleSheet.absoluteFill}
            contentStyle={ground}
            headerConfig={HIDDEN_HEADER}
            gestureEnabled={false}
          >
            <AndroidPage page={entry} onBack={back}>
              {children(entry)}
            </AndroidPage>
          </ScreenStackItem>
        ))}
      </ScreenStack>
    </ScreenModal>
  );
}

export function AndroidPage({
  page,
  onBack,
  children,
}: {
  readonly page: SettingsPage;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  return (
    <View
      testID={`settings-page-${page}`}
      className="flex-1 bg-surface-grouped"
      style={{ paddingTop: insets.top }}
    >
      <View className="h-16 flex-row items-center gap-1 px-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          testID="settings-back"
          className="size-12 items-center justify-center rounded-full active:bg-fill-regular"
        >
          <Icon accessible={false} name="arrow-back" size={24} color={colors.fg} />
        </Pressable>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          maxFontSizeMultiplier={1.4}
          className="min-w-0 flex-1 text-headline text-fg"
        >
          {PAGE_TITLE[page]}
        </Text>
      </View>
      {scrollsItself(page) ? (
        <View style={styles.fill}>{children}</View>
      ) : (
        <FormScrollView
          style={styles.fill}
          contentContainerStyle={{ paddingBottom: insets.bottom + BODY_FOOT }}
        >
          {children}
        </FormScrollView>
      )}
    </View>
  );
}

/** The page that the window opens with: it has no first page, its list stands beside every page. */
const WINDOW_FIRST: SettingsPage = "appearance";
const WINDOW = { width: 720, height: 640, list: 264 } as const;
/** iPhone Duo, open: both halves are equal, so the line between them is the fold. */
const FOLD = { width: 776, height: 640, list: 388 } as const;

export function SettingsWindow({
  account,
  ...pages
}: FrameProps & { readonly account: SettingsAccount }) {
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      supportedOrientations={ORIENTATIONS}
      onRequestClose={pages.onClose}
      testID="settings"
    >
      <View className="flex-1 items-center justify-center">
        <Pressable
          accessibilityLabel="Close"
          onPress={pages.onClose}
          className="bg-fill-scrim"
          style={StyleSheet.absoluteFill}
        />
        <SettingsWindowBody
          account={account}
          {...pages}
          fold={Platform.OS === "ios" && !Platform.isPad}
        />
      </View>
    </Modal>
  );
}

export function SettingsWindowBody({
  account,
  fold,
  page,
  onPage,
  onClose,
  children,
}: FrameProps & { readonly account: SettingsAccount; readonly fold: boolean }) {
  const screen = useWindowDimensions();
  const elevations = useElevations();
  const size = fold ? FOLD : WINDOW;
  const shown = page === "open" ? WINDOW_FIRST : page;
  const parent = parentPage(shown);
  // Only a page inside a page has Back: the others are all in the list.
  const backTo = parent === "open" ? undefined : parent;
  const listed = pagePath(shown)[1];
  return (
    <View
      accessibilityViewIsModal
      className="flex-row overflow-hidden rounded-[34px] bg-surface-modal"
      style={{
        width: Math.min(size.width, screen.width),
        height: Math.min(size.height, screen.height - 48),
        boxShadow: elevations.overlay,
      }}
    >
      <View
        className="gap-0.5 border-line px-3"
        style={[styles.list, { width: size.list }]}
        testID="settings-list"
      >
        <Text
          accessibilityRole="header"
          // The list has one width and does not scroll, so its words grow as far as that lets them.
          maxFontSizeMultiplier={1.4}
          className="px-2 pb-3.5 pt-[26px] text-headline font-bold text-fg"
        >
          {PAGE_TITLE.open}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Account, ${account.name}`}
          accessibilityState={{ selected: listed === "account" }}
          onPress={() => onPage("account")}
          testID="settings-account"
          className={`mb-2.5 min-h-[64px] flex-row items-center gap-3 rounded-[18px] px-2.5 active:opacity-70 ${listed === "account" ? "bg-fill-selected" : ""}`}
        >
          <PersonMark name={account.name} size={44} />
          <PersonText {...account} />
        </Pressable>
        {LISTED_PAGES.map((entry) => (
          <Pressable
            key={entry}
            accessibilityRole="button"
            accessibilityState={{ selected: listed === entry }}
            onPress={() => onPage(entry)}
            testID={`settings-${entry}`}
            className={`min-h-11 flex-row items-center gap-3 rounded-[14px] px-3 active:opacity-70 ${listed === entry ? "bg-fill-selected" : ""}`}
          >
            <PageIcon page={entry} />
            <Text maxFontSizeMultiplier={1.4} className="text-title text-fg">
              {PAGE_TITLE[entry]}
            </Text>
          </Pressable>
        ))}
        <VersionText className="mt-auto px-3 pb-5" />
      </View>
      <View className="min-w-0 flex-1" testID={`settings-page-${shown}`}>
        <PageHead
          title={PAGE_TITLE[shown]}
          backTo={backTo && PAGE_TITLE[backTo]}
          onBack={() => backTo && onPage(backTo)}
          onClose={onClose}
        />
        {scrollsItself(shown) ? (
          <View style={styles.fill}>{children(shown)}</View>
        ) : (
          <FormScrollView key={shown} style={styles.fill} contentContainerStyle={styles.windowPage}>
            {children(shown)}
          </FormScrollView>
        )}
      </View>
    </View>
  );
}

const HIDDEN_HEADER = { hidden: true } as const;
const ORIENTATIONS: ("portrait" | "portrait-upside-down" | "landscape")[] = [
  "portrait",
  "portrait-upside-down",
  "landscape",
];

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { borderRightWidth: StyleSheet.hairlineWidth },
  windowPage: { paddingBottom: 20 },
});
