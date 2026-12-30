// Gallery: infrastructure primitives (native sheet, scroll containers, virtual list, horizontal pager, swipe actions, pull-to-refresh).
// Container components use fixed heights so they do not expand unboundedly inside Gallery's outer ScrollView.
import { useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type PagerView from "react-native-pager-view";

import {
  Button,
  ContentScrollAnchor,
  FlashList,
  FormScrollView,
  Input,
  LineTabs,
  PopoverSheet,
  PullRefreshControl,
  Row,
  Screen,
  Sheet,
  SheetFlashList,
  SheetFooter,
  SheetHeader,
  SheetScrollView,
  SideMenu,
  SwipeActions,
  SwipePager,
  useSheet,
  useSwipeTabsPager,
  type ScreenSurface,
} from "../../../ui/index.ts";
import { FILTER_OPTIONS, noop, SPACE, SPACE_NAMES, type FilterValue } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const LIST_ITEMS = Array.from({ length: 30 }, (_, index) => `Terminal ${index + 1}`);

function SheetDemo({
  size,
  withFooter = false,
}: {
  size: "content" | "two-detent" | "large";
  withFooter?: boolean;
}) {
  const sheet = useSheet();
  const title = withFooter
    ? "Open sheet with footer"
    : size === "large"
      ? "Open long-list sheet"
      : "Open content sheet";
  return (
    <>
      <Button variant="secondary" onPress={() => void sheet.present()}>
        {title}
      </Button>
      <Sheet
        controller={sheet}
        size={size}
        testID={`gallery-sheet-${withFooter ? "footer" : size}`}
      >
        <SheetHeader title={size === "large" ? "All terminals" : "Add computer"} close />
        {size === "large" ? (
          <SheetFlashList
            data={LIST_ITEMS}
            renderItem={({ item }) => <Row label={item} value="Online" divider inset />}
          />
        ) : (
          <SheetScrollView underHeader contentContainerClassName="gap-2 p-4">
            <Text className="text-body text-fg">
              Sign in with the same account on your computer and it will appear here.
            </Text>
            <Button onPress={() => sheet.cancel()}>Got it</Button>
          </SheetScrollView>
        )}
        {withFooter && (
          <SheetFooter>
            <View className="flex-row items-center gap-2 border-t border-line-hair bg-surface-card p-4">
              <Input className="flex-1" accessibilityLabel="Note" placeholder="Write a note" />
              <Button onPress={sheet.cancel}>Done</Button>
            </View>
          </SheetFooter>
        )}
      </Sheet>
    </>
  );
}

function PopoverSheetDemo() {
  const sheet = useSheet();
  return (
    <>
      <Button variant="secondary" onPress={() => void sheet.present()}>
        Open popover sheet
      </Button>
      <PopoverSheet controller={sheet} left={16} top={120} width={320}>
        <View className="gap-2 p-4">
          <Text className="text-body text-fg">It hangs from its button, over the list only.</Text>
          <Button onPress={() => sheet.cancel()}>Got it</Button>
        </View>
      </PopoverSheet>
    </>
  );
}

function SwipePagerDemo() {
  const [value, setValue] = useState<FilterValue>("all");
  const pagerRef = useRef<PagerView | null>(null);
  const values = FILTER_OPTIONS.map((option) => option.value);
  const binding = useSwipeTabsPager(values, value, setValue, pagerRef);
  return (
    <View className="h-[160px]">
      <LineTabs
        options={FILTER_OPTIONS}
        value={value}
        onChange={setValue}
        position={binding.position}
      />
      <SwipePager
        values={values}
        binding={binding}
        pagerRef={pagerRef}
        renderPage={(page) => (
          <View className="flex-1 items-center justify-center">
            <Text className="text-body text-fg-muted">{page}</Text>
          </View>
        )}
      />
    </View>
  );
}

function PullRefreshDemo() {
  const [refreshing, setRefreshing] = useState(false);
  return (
    <View className="h-[140px]">
      <ScrollView
        refreshControl={
          <PullRefreshControl refreshing={refreshing} onRefresh={() => setRefreshing(true)} />
        }
      >
        <Text className="p-4 text-body text-fg-muted">Pull down here to refresh.</Text>
        <Button size="small" variant="secondary" onPress={() => setRefreshing(false)}>
          Stop refreshing
        </Button>
      </ScrollView>
    </View>
  );
}

function ScreenDemo({ surface }: { surface: ScreenSurface }) {
  return (
    <View className="h-[80px] overflow-hidden rounded-card">
      <Screen surface={surface}>
        <Text className="p-4 text-body text-fg">{`surface=${surface}`}</Text>
      </Screen>
    </View>
  );
}

export const infraEntries: readonly GalleryEntry[] = [
  {
    component: "Sheet",
    states: [
      { label: "size=content", render: () => <SheetDemo size="content" /> },
      { label: "size=two-detent", render: () => <SheetDemo size="two-detent" /> },
      { label: "size=large", render: () => <SheetDemo size="large" /> },
    ],
  },
  {
    component: "PopoverSheet",
    states: [{ label: "Default", render: () => <PopoverSheetDemo /> }],
  },
  {
    component: "SheetFooter",
    states: [
      {
        label: "Keyboard-aware footer",
        render: () => <SheetDemo size="large" withFooter />,
      },
    ],
  },
  {
    component: "SheetScrollView",
    states: [
      {
        label: "Plain ScrollView outside sheet",
        render: () => (
          <SheetScrollView style={{ maxHeight: 80 }}>
            {SPACE_NAMES.map((name) => (
              <Row key={name} label={name} value="Online" />
            ))}
          </SheetScrollView>
        ),
      },
    ],
  },
  {
    component: "SheetFlashList",
    states: [
      {
        label: "Plain FlashList outside sheet",
        render: () => (
          <View className="h-[120px]">
            <SheetFlashList
              data={LIST_ITEMS}
              renderItem={({ item }) => <Row label={item} value="Online" />}
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "FlashList",
    states: [
      {
        label: "30-row virtualized list",
        render: () => (
          <View className="h-[160px]">
            <FlashList
              data={LIST_ITEMS}
              renderItem={({ item }) => <Row label={item} value="Idle" divider />}
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "FormScrollView",
    states: [
      {
        label: "Form scroll container",
        render: () => (
          <View className="h-[100px]">
            <FormScrollView contentContainerClassName="gap-2 p-2">
              <Text className="text-body text-fg">
                Scrolls to the focused input when the keyboard opens.
              </Text>
              <Button variant="secondary" onPress={noop}>
                Save
              </Button>
            </FormScrollView>
          </View>
        ),
      },
    ],
  },
  {
    component: "ContentScrollAnchor",
    states: [
      {
        label: "Pass-through subtree",
        render: () => (
          <ContentScrollAnchor>
            <Text className="text-body text-fg-muted">
              Primary scroll container anchor (currently pass-through).
            </Text>
          </ContentScrollAnchor>
        ),
      },
    ],
  },
  {
    component: "SideMenu",
    states: [
      {
        label: "Swipe the page to the right",
        render: () => (
          <View className="h-[240px]">
            <SideMenu
              menu={<Text className="p-[16px] text-title text-fg">Menu</Text>}
              testID="menu"
            >
              <View className="flex-1 justify-center bg-surface-canvas p-[16px]">
                <Text className="text-title text-fg">Page</Text>
              </View>
            </SideMenu>
          </View>
        ),
      },
    ],
  },
  {
    component: "Screen",
    states: (["plain", "grouped", "chat"] as const).map((surface) => ({
      label: `surface=${surface}`,
      render: () => <ScreenDemo surface={surface} />,
    })),
  },
  {
    component: "SwipePager",
    states: [{ label: "Linked with LineTabs", render: () => <SwipePagerDemo /> }],
  },
  {
    component: "SwipeActions",
    states: [
      {
        label: "Sidebar surface with leading and trailing swipe actions",
        render: () => (
          <SwipeActions
            testID="gallery-swipe"
            surface="sidebar"
            actions={[
              {
                key: "archive",
                label: "Archive",
                icon: "folder-open-outline",
                tone: "neutral",
                onPress: noop,
              },
              {
                key: "delete",
                label: "Delete",
                icon: "trash-outline",
                tone: "destructive",
                onPress: noop,
              },
            ]}
            leadingActions={[
              { key: "read", label: "Read", icon: "checkmark", tone: "accent", onPress: noop },
            ]}
          >
            <Row label={SPACE} value="Swipe left or right" />
          </SwipeActions>
        ),
      },
    ],
  },
  {
    component: "PullRefreshControl",
    states: [{ label: "Controlled refresh", render: () => <PullRefreshDemo /> }],
  },
];
