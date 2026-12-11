import type { PageHeader, PageHeaderItem } from "../page-header/page-header.ts";
import { FilterChips, FilterHeader, type FilterHeaderOption } from "../ui/index.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { isOffline, type ComputerFilter } from "./inbox-view.ts";

// Inbox header: filter by computer plus the Settings gear. On phones it is a native pinned bar (decision 0125):
// iOS (IOSInbox) puts a leading native filter menu and a trailing gear in the large-title bar; Android (AndroidInbox)
// keeps the gear in the M3 top app bar and shows the filter as chips in the scrolling content. The iPad sidebar still
// renders the in-content `InboxHeader` until it gets its own native bar (SIGO-663).

const ALL = "all";
const FILTER_LABEL = "Filter by computer";

function filterValue(filter: ComputerFilter) {
  return filter.kind === "all" ? ALL : `computer:${filter.id}`;
}

function filterOf(value: string): ComputerFilter {
  return value.startsWith("computer:")
    ? { kind: "computer", id: value.slice("computer:".length) }
    : { kind: "all" };
}

function filterOptions(
  inboxes: readonly ComputerInbox[],
): (FilterHeaderOption & { readonly testID: string })[] {
  return [
    { value: ALL, label: "All computers", testID: "inbox-filter-all" },
    ...inboxes.map((inbox) => ({
      value: filterValue({ kind: "computer", id: inbox.computer.id }),
      label: isOffline(inbox) ? `${inbox.computer.name} (Offline)` : inbox.computer.name,
      triggerLabel: inbox.computer.name,
      testID: `inbox-filter-${inbox.computer.id}`,
    })),
  ];
}

interface InboxHeaderProps {
  inboxes: readonly ComputerInbox[];
  filter: ComputerFilter;
  onFilter: (filter: ComputerFilter) => void;
  /** Top-right gear button: opens Settings. */
  onSettings: () => void;
}

/** The filter only appears with more than one computer. */
function showsFilter(inboxes: readonly ComputerInbox[]) {
  return inboxes.length > 1;
}

/** Native bar description for the phone Inbox tab. Android omits the filter (chips live in content). */
export function inboxPageHeader({
  inboxes,
  filter,
  onFilter,
  onSettings,
  platform,
  scrolled,
}: InboxHeaderProps & { platform: "ios" | "android"; scrolled: boolean }): PageHeader {
  const settings: PageHeaderItem = {
    kind: "button",
    icon: "settings-outline",
    accessibilityLabel: "Settings",
    onPress: onSettings,
    testID: "inbox-settings",
  };
  const value = filterValue(filter);
  const options = filterOptions(inboxes);
  const current = options.find((option) => option.value === value) ?? options[0];
  const filterMenu: PageHeaderItem = {
    kind: "menu",
    accessibilityLabel: FILTER_LABEL,
    menuTitle: FILTER_LABEL,
    title: current?.triggerLabel ?? current?.label ?? "All computers",
    testID: "inbox-filter",
    actions: options.map((option) => ({
      title: option.label,
      checked: option.value === value,
      onPress: () => onFilter(filterOf(option.value)),
      testID: option.testID,
    })),
  };
  return {
    title: "Inbox",
    titleMode: "large",
    ...(platform === "ios" && showsFilter(inboxes) && { left: [filterMenu] }),
    right: [settings],
    scrolled,
  };
}

/** Android Inbox computer filter: chips as the first scrolling content row under the pinned top app bar. */
export function InboxFilterChips({
  inboxes,
  filter,
  onFilter,
}: Pick<InboxHeaderProps, "inboxes" | "filter" | "onFilter">) {
  if (!showsFilter(inboxes)) return null;
  return (
    <FilterChips
      filter={{
        label: FILTER_LABEL,
        options: filterOptions(inboxes),
        value: filterValue(filter),
        onSelect: (value: string) => onFilter(filterOf(value)),
      }}
    />
  );
}

/** In-content Inbox header for the iPad sidebar (no native bar there yet, SIGO-663). */
export function InboxHeader({ inboxes, filter, onFilter, onSettings }: InboxHeaderProps) {
  return (
    <FilterHeader
      title="Inbox"
      actions={[
        {
          icon: "settings-outline",
          accessibilityLabel: "Settings",
          onPress: onSettings,
          testID: "inbox-settings",
        },
      ]}
      {...(showsFilter(inboxes) && {
        filter: {
          label: FILTER_LABEL,
          options: filterOptions(inboxes),
          value: filterValue(filter),
          onSelect: (value: string) => onFilter(filterOf(value)),
          testID: "inbox-filter",
        },
      })}
    />
  );
}
