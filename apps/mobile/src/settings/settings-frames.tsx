// The three frames around the pages of Settings (board IOSSettings, decision 0236): one sheet on iPhone, pages of their
// own on Android, and from 740 wide the window of Desktop.
import type { ReactNode } from "react";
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
  useGroupedGround,
  type SheetController,
} from "../ui/index.ts";
import { VersionText, type SettingsAccount } from "./account-pages.tsx";
import { SettingsIcon } from "./settings-icons.tsx";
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

/**
 * Title at the left, one round button to close, and one to go back when there is a page behind this one. The first page
 * of the phone has no title: it starts with the person.
 */
function PageHead({
  title,
  backTo,
  onBack,
  onClose,
}: {
  readonly title: string | undefined;
  readonly backTo: string | undefined;
  readonly onBack: () => void;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      // Without a title it lies over the page, which scrolls away under the round button.
      pointerEvents="box-none"
      className={`flex-row items-center gap-[12px] pr-[16px] pt-[4px] ${backTo === undefined ? "pl-[20px]" : "pl-[16px]"} ${title === undefined ? "absolute inset-x-0 top-0 z-10 justify-end" : ""}`}
      style={{ height: HEAD_HEIGHT }}
    >
      {backTo !== undefined && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Back to ${backTo}`}
          onPress={onBack}
          testID="settings-back"
          className="size-[44px] items-center justify-center rounded-full bg-fill-chip active:opacity-70"
        >
          <Icon accessible={false} name="chevron-back" size={18} color={colors.fg} />
        </Pressable>
      )}
      {title !== undefined && (
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          // The bar has one height, so its title grows as far as that lets it.
          maxFontSizeMultiplier={1.4}
          className="min-w-0 flex-1 text-headline font-bold text-fg"
        >
          {title}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={onClose}
        testID="settings-close"
        className="size-[44px] items-center justify-center rounded-full bg-fill-chip active:opacity-70"
      >
        <Icon accessible={false} name="close" size={16} color={colors.fgMuted} />
      </Pressable>
    </View>
  );
}

/** What stands in the sheet. It is as tall in every page, so nothing jumps. */
export function SettingsSheetBody({
  page,
  onPage,
  onClose,
  height,
  children,
}: FrameProps & { readonly height: number }) {
  const parent = parentPage(page);
  const first = parent === undefined;
  return (
    <View testID={`settings-page-${page}`} style={{ height }}>
      <View
        accessible={false}
        className="absolute left-1/2 top-[6px] -ml-[18px] h-[5px] w-[36px] rounded-full bg-fill-key-active"
      />
      <PageHead
        title={first ? undefined : PAGE_TITLE[page]}
        backTo={parent && PAGE_TITLE[parent]}
        onBack={() => parent && onPage(parent)}
        onClose={onClose}
      />
      {scrollsItself(page) ? (
        <View style={styles.fill}>{children(page)}</View>
      ) : (
        <SheetScrollView
          key={page}
          style={styles.fill}
          contentContainerStyle={first ? styles.firstPage : styles.page}
        >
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
    <Sheet controller={controller} surface="grouped" testID="settings">
      <SettingsSheetBody {...body} height={height - insets.top - insets.bottom - BODY_FOOT} />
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
      <View className="h-[64px] flex-row items-center gap-[4px] px-[4px]">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          testID="settings-back"
          className="size-[48px] items-center justify-center rounded-full active:bg-fill-regular"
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
  const ground = useGroupedGround();
  const size = fold ? FOLD : WINDOW;
  const shown = page === "open" ? WINDOW_FIRST : page;
  const parent = parentPage(shown, true);
  // Only a page inside a page has Back: the others are all in the list.
  const backTo = parent === "open" ? undefined : parent;
  const listed = pagePath(shown, true)[1];
  return (
    <View
      accessibilityViewIsModal
      className="flex-row overflow-hidden rounded-[34px]"
      style={{
        backgroundColor: ground,
        width: Math.min(size.width, screen.width),
        height: Math.min(size.height, screen.height - 48),
        boxShadow: elevations.overlay,
      }}
    >
      <View
        className="gap-[2px] border-line px-[12px]"
        style={[styles.list, { width: size.list }]}
        testID="settings-list"
      >
        <Text
          accessibilityRole="header"
          // The list has one width and does not scroll, so its words grow as far as that lets them.
          maxFontSizeMultiplier={1.4}
          className="px-[8px] pb-[14px] pt-[26px] text-headline font-bold text-fg"
        >
          {PAGE_TITLE.open}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Account, ${account.name}`}
          accessibilityState={{ selected: listed === "account" }}
          onPress={() => onPage("account")}
          testID="settings-account"
          className={`mb-[10px] min-h-[64px] flex-row items-center gap-[12px] rounded-[18px] px-[10px] active:opacity-70 ${listed === "account" ? "bg-fill-selected" : ""}`}
        >
          <PersonMark name={account.name} size={48} />
          <PersonText {...account} />
        </Pressable>
        {LISTED_PAGES.map((entry) => (
          <Pressable
            key={entry}
            accessibilityRole="button"
            accessibilityState={{ selected: listed === entry }}
            onPress={() => onPage(entry)}
            testID={`settings-${entry}`}
            className={`min-h-[44px] flex-row items-center gap-[12px] rounded-[14px] px-[12px] active:opacity-70 ${listed === entry ? "bg-fill-selected" : ""}`}
          >
            <SettingsIcon name={entry} />
            <Text maxFontSizeMultiplier={1.4} className="text-title text-fg">
              {PAGE_TITLE[entry]}
            </Text>
          </Pressable>
        ))}
        <VersionText className="mt-auto px-[12px] pb-[20px]" />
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
          <FormScrollView key={shown} style={styles.fill} contentContainerStyle={styles.page}>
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
  page: { paddingBottom: 20 },
  firstPage: { paddingTop: 30, paddingBottom: 20 },
});
