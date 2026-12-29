// Test helpers for native page headers (SIGO-658). Tests render `react-native-screens` as host strings
// (`src/test/setup.ts`), so a stack item's header is a plain `headerConfig` prop: assert it here instead of
// rendering native views. Used by shell, page, and stack host tests; never imported by production code.
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type {
  HeaderBarButtonItem,
  HeaderBarButtonItemMenuAction,
  ScreenStackHeaderConfigProps,
} from "react-native-screens";
import type { TestInstance } from "test-renderer";

import type { PageHeaderPatch, PageHeaderSlots } from "./page-header-slot.tsx";

/** `headerConfig` of the `ScreenStackItem` with `screenId` (default: the `PageStack` item `"page"`). */
export function stackItemHeader(
  container: TestInstance,
  screenId = "page",
): ScreenStackHeaderConfigProps {
  const item = container.queryAll(
    (node) => node.type === "ScreenStackItem" && node.props.screenId === screenId,
  )[0];
  if (!item) throw new Error(`ScreenStackItem ${screenId} not rendered`);
  return item.props.headerConfig as ScreenStackHeaderConfigProps;
}

/** iOS native bar item on either side, found by accessibility label. */
export function barItem(
  config: ScreenStackHeaderConfigProps,
  accessibilityLabel: string,
): HeaderBarButtonItem | undefined {
  return [
    ...(config.headerLeftBarButtonItems ?? []),
    ...(config.headerRightBarButtonItems ?? []),
  ].find((item) => item.type !== "spacing" && item.accessibilityLabel === accessibilityLabel);
}

/** Menu rows of an iOS native menu bar item, as `{ title, checked }` (`checked` undefined for command rows). */
export function menuRows(item: HeaderBarButtonItem | undefined) {
  if (item?.type !== "menu") throw new Error("Not a menu bar item");
  return item.menu.items
    .filter((row): row is HeaderBarButtonItemMenuAction => row.type === "action")
    .map((row) => ({
      title: row.title,
      checked: row.state === undefined ? undefined : row.state === "on",
    }));
}

/** Runs the onPress of the menu row titled `title`, like choosing it from the native `UIMenu`. */
export function pressMenuRow(item: HeaderBarButtonItem | undefined, title: string): void {
  if (item?.type !== "menu") throw new Error("Not a menu bar item");
  const row = item.menu.items.find(
    (entry): entry is HeaderBarButtonItemMenuAction =>
      entry.type === "action" && entry.title === title,
  );
  if (!row) throw new Error(`Menu row ${title} not found`);
  row.onPress();
}

/**
 * Header subview elements in `headerConfig.children` by host type, e.g. `ScreenStackHeaderRightView`,
 * `ScreenStackHeaderCenterView`, `ScreenStackHeaderSearchBarView`. Render `.props.children` with `createRoot`
 * to assert their content.
 */
export function headerSubviews(config: ScreenStackHeaderConfigProps, type: string): ReactElement[] {
  const out: ReactElement[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child as ReactNode);
      return;
    }
    if (!isValidElement(node)) return;
    if (node.type === type) out.push(node);
    walk((node.props as { children?: ReactNode }).children);
  };
  walk(config.children);
  return out;
}

/** What a `PageTitle` in a header says, where the test stands in for the component. */
export function titleIn(element: ReactNode): { title?: string; subtitle?: string } | undefined {
  return isValidElement<{ title?: string; subtitle?: string }>(element) ? element.props : undefined;
}

/**
 * `PageHeaderSlotProvider` slots that record each patch a page publishes into `published`, and `undefined` when the
 * page withdraws it (unmount, or an `undefined` patch).
 */
export function publishInto(published: (PageHeaderPatch | undefined)[]): PageHeaderSlots {
  return {
    publish: (_slotId, patch) => published.push(patch),
    withdraw: () => published.push(undefined),
  };
}
