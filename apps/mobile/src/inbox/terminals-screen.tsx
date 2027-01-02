// The first page (board PhoneTerminals, decision 0234): every agent on every computer, in the order of what it waits
// for. The menu beside its name has the Spaces; with one of them in front, the page is that Space.
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useState } from "react";
import { Platform, View } from "react-native";

import { ComputerAccessBody } from "../account/computer-access-body.tsx";
import { NoComputerGuide } from "../account/no-computer-guide.tsx";
import type { Computer } from "../account/use-computers.ts";
import { DevRelayTiming } from "../environment/relay-timing.tsx";
import { menuHeaderItem, type PageHeaderItem } from "../page-header/page-header.ts";
import { PageScroll } from "../page-header/page-scroll.tsx";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { supportsLiquidGlass } from "../ui/foundation/liquidGlass.ts";
import { Sheet, TitleSwitcher, useSheetWith } from "../ui/index.ts";
import { SKELETON_AFTER_MS, useAfter } from "../ui/patterns/chat-thread/useAfter.ts";
import { LarkAccessNotice, useLarkAccess } from "../workspaces/lark-access.tsx";
import type { TaskWaiting } from "../workspaces/task-waiting.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import { ComputerFeeds } from "./computer-feeds.tsx";
import { EntryMenu, type EntryMenuChoice } from "./entry-menu.tsx";
import type { InboxComputersState } from "./inbox-visibility.ts";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import { NotifyOffer } from "./notify-offer.tsx";
import { PersonSheetBody } from "./person-sheet.tsx";
import { QuickReply } from "./quick-reply.tsx";
import { useSpaceMenu } from "./space-menu.tsx";
import type { TerminalRowContext } from "./terminal-row.tsx";
import { TerminalsGroups } from "./terminals-groups.tsx";
import { Blank, Loading, Note, Updating } from "./terminals-notes.tsx";
import { DeviceRequests, Notices } from "./terminals-notices.tsx";
import { chooseSpace, showComputer } from "./terminals-space-store.ts";
import { outsideKey } from "./terminals-view.ts";
import { useInboxActions } from "./use-inbox-actions.ts";
import { useInboxVerificationState } from "./use-inbox-verification-state.ts";
import type { InboxVerification } from "./use-inbox-verification.ts";
import { useNow } from "./use-now.ts";
import type { Terminals } from "./use-terminals.ts";

const ALL_SPACES = "All Spaces";
const NONE: readonly never[] = [];

export interface TerminalsScreenProps {
  readonly service: URL;
  readonly inboxes: readonly ComputerInbox[];
  readonly terminals: Terminals;
  readonly feed: AccountInboxFeed;
  /** The page is on the screen: only then it follows what waits. */
  readonly live: boolean;
  readonly onRetry: (environmentId: string) => void;
  /** What a notification asked for; it is checked before its terminal opens. */
  readonly initialVerification: InboxVerification | undefined;
  readonly openTerminal: (
    reference: TerminalReference,
    title?: string,
    place?: TerminalPlace,
  ) => void;
  /** The terminal that is open beside the list. */
  readonly selected?: TerminalReference | undefined;
  readonly workspaceItems?: readonly WorkspaceInboxItem[] | undefined;
  readonly workspaceWaiting?: TaskWaiting | undefined;
  readonly workspaceNotifications?: readonly AccountNotification[] | undefined;
  readonly workspaceHandlers?: WorkspaceInboxHandlers | undefined;
  readonly computers: readonly Computer[] | undefined;
  readonly computersState: InboxComputersState;
  /** The computer that the phone may ask for access. */
  readonly foreground: string | undefined;
  readonly networkEpoch: number;
  /** Opens the list of places: the side menu of the phone, or the panel under the title on a wide screen. */
  readonly onPlaces: () => void;
  /** The list stands beside what is open, on a wide screen. */
  readonly split: boolean;
  /** Starts something new: the `+` in the bar. */
  readonly onNew: () => void;
  readonly onOpenChanges: (reference: TerminalReference, title: string) => void;
  /** Android has Search in the bar; the iPhone has it beside the tabs. */
  readonly onSearch?: (() => void) | undefined;
}

export function TerminalsScreen({
  service,
  inboxes,
  terminals,
  feed,
  live,
  computers: account = NONE,
  computersState,
  foreground,
  networkEpoch,
  onRetry,
  initialVerification,
  openTerminal,
  onOpenChanges,
  onPlaces,
  split,
  onNew,
  onSearch,
  selected,
  workspaceItems = NONE,
  workspaceWaiting,
  workspaceNotifications = NONE,
  workspaceHandlers,
}: TerminalsScreenProps) {
  const now = useNow();
  const android = useMobilePlatform() === "android";
  const { scrolled, scrollProps } = usePageScrolled();
  const [markFailed, setMarkFailed] = useState(false);
  const menu = useSheetWith<InboxEntry, EntryMenuChoice>();
  const person = useSheetWith<WorkspaceInboxItem>();
  const { verification, replying, setReplying } = useInboxVerificationState({
    service,
    inboxes,
    feed,
    initialVerification,
    openTerminal,
  });
  const access = useLarkAccess(service, live);
  const { view, chosen, computers, still, hasRows, loading, inPage, oldNote, updating, reachOf } =
    terminals;
  const showUpdating = useAfter(SKELETON_AFTER_MS, updating.length > 0 ? "updating" : undefined);
  const showSpaceOf = (entry: InboxEntry) => {
    const { environmentId } = entry.reference;
    chooseSpace(terminals.spaceOf(entry)?.key ?? outsideKey(environmentId), environmentId);
  };
  const { decide, mark, open, quickReply, placeOf } = useInboxActions({
    feed,
    service,
    inboxes,
    verification,
    openTerminal,
    setReplying,
    setMarkFailed,
  });
  const counted = (group: string) =>
    view.sections.find((section) => section.group === group)?.rows.length ?? 0;
  const spaceMenu = useSpaceMenu({
    service,
    space: chosen?.space,
    live: live && !!chosen && reachOf(chosen.environmentId) === "live",
    working: counted("active"),
    waiting: counted("attention"),
    onOpenChanges,
  });

  const nameOf = (environmentId: string) => computers.get(environmentId)?.name ?? "";
  const retryAll = () => {
    computersState.onRetry();
    for (const { computer } of inboxes) onRetry(computer.id);
  };
  const context: TerminalRowContext = {
    service,
    now,
    reachOf,
    spaceOf: terminals.spaceOf,
    inSpace: chosen !== undefined,
    selected,
    onOpen: open,
    onOpenShell: ({ reference, name, place }) => {
      verification.cancel();
      openTerminal(reference, name, place);
    },
    onMark: mark,
    onQuickReply: quickReply,
    onMenu: (entry) => void menu.present(entry),
  };

  const place = chosen?.name ?? ALL_SPACES;
  const { accountName, onConfirmDevice } = computersState;
  const noComputer = !hasRows && !loading && account.length === 0;
  const guide =
    noComputer && !computersState.failed && accountName !== undefined && onConfirmDevice
      ? { name: accountName, onConfirmDevice }
      : undefined;
  const awaySpace = chosen && !still && reachOf(chosen.environmentId) === "away";

  function empty() {
    if (loading) return <Loading onRetry={retryAll} />;
    if (still)
      return (
        <Blank
          title="No connection"
          text="Check your connection and try again."
          onRetry={retryAll}
        />
      );
    if (guide) return <NoComputerGuide {...guide} />;
    if (chosen)
      return awaySpace ? null : (
        <Blank
          title={chosen.space ? `Nothing runs in ${chosen.name}` : "Nothing is running"}
          text="Say what to do, and an agent starts there."
        />
      );
    if (inPage)
      return (
        <ComputerAccessBody
          key={inPage.id}
          service={service}
          computer={inPage}
          active={live}
          networkEpoch={networkEpoch}
        />
      );
    if (terminals.refused.length > 0) return null;
    if (terminals.unreachable)
      return (
        <Blank
          title="No computer can be reached"
          text="Check that one is on and has Sigo open."
          onRetry={retryAll}
        />
      );
    return <Blank art title="Nothing is running" text="Say what to do, and an agent starts." />;
  }

  const elsewhere = terminals.waitsElsewhere;
  // The menu button carries the dot, where the system can draw one.
  const dotOnMenu = !split && supportsLiquidGlass(Platform);
  const switcher = (
    <TitleSwitcher
      title={place}
      accessibilityLabel={[
        place,
        // The menu button says it on a phone.
        split && elsewhere && "something needs you in another Space",
        "choose a Space",
        showUpdating && "updating",
      ]
        .filter(Boolean)
        .join(", ")}
      waits={elsewhere && !dotOnMenu}
      chevron={split}
      updating={showUpdating}
      onPress={onPlaces}
      testID="terminals-switcher"
    />
  );
  const right: PageHeaderItem[] = [
    ...(onSearch
      ? [
          {
            kind: "button",
            icon: "search",
            accessibilityLabel: "Search",
            testID: "terminals-search",
            onPress: onSearch,
          } as const,
        ]
      : []),
    ...(spaceMenu.item ? [spaceMenu.item] : []),
    {
      kind: "button",
      icon: "add",
      accessibilityLabel: "New",
      testID: "terminals-new",
      onPress: onNew,
    },
  ];
  return (
    <PageStack
      header={{
        title: "",
        ...(!split && { left: [menuHeaderItem(onPlaces, "terminals-menu", elsewhere)] }),
        ...(android ? { titleView: switcher } : { leadingView: switcher }),
        right,
        scrolled,
      }}
    >
      <PageScroll
        {...(guide && { className: "bg-surface-grouped" })}
        {...scrollProps}
        testID="terminals-screen"
      >
        {oldNote !== undefined && hasRows && <Note>{oldNote}</Note>}
        {updating.length > 0 && <Updating names={updating} onRetry={retryAll} />}
        {awaySpace && (
          <Note>{`${nameOf(chosen.environmentId)} is offline. Its agents keep running.`}</Note>
        )}
        <Notices
          notice={verification.notice}
          markFailed={markFailed}
          refused={inPage ? NONE : terminals.refused}
          onOpenComputer={showComputer}
        />
        {foreground !== undefined && reachOf(foreground) === "live" && (
          <DeviceRequests service={service} environmentId={foreground} live={live} />
        )}
        {!chosen &&
          access.data?.map((item) => (
            <View key={item.id} className="px-5">
              <LarkAccessNotice service={service} workspaceId={item.id} item={item} />
            </View>
          ))}
        {hasRows ? (
          <TerminalsGroups
            view={view}
            place={chosen ? JSON.stringify(chosen) : "all"}
            context={context}
            approvals={chosen ? NONE : terminals.approvals}
            onApprovalDecision={decide}
            people={chosen ? NONE : workspaceItems}
            workspaceWaiting={chosen ? undefined : workspaceWaiting}
            onPerson={(item) => void person.present(item)}
            notifications={chosen ? NONE : workspaceNotifications}
            handlers={workspaceHandlers}
            shells={terminals.shells}
          />
        ) : (
          empty()
        )}
        {inboxes.length > 0 && !loading && <NotifyOffer service={service} inboxes={inboxes} />}
        {__DEV__ && inboxes.length === 1 && inboxes[0] && (
          <DevRelayTiming environmentId={inboxes[0].computer.id} />
        )}
      </PageScroll>
      <ComputerFeeds
        service={service}
        computers={account}
        active={live}
        networkEpoch={networkEpoch}
      />
      {/* Outside the ScrollView, which would take the first tap on a sheet while the keyboard is up. */}
      {replying && (
        <QuickReply
          key={JSON.stringify(replying.request)}
          service={service}
          feed={feed}
          entry={replying.entry}
          request={replying.request}
          computerName={nameOf(replying.entry.reference.environmentId)}
          now={now}
          onClose={() => setReplying(undefined)}
          onOpenTerminal={() => {
            setReplying(undefined);
            openTerminal(replying.entry.reference, replying.entry.title, placeOf(replying.entry));
          }}
          onMark={(action) => mark(replying.entry, action)}
          onShowInComputers={() => showSpaceOf(replying.entry)}
        />
      )}
      <EntryMenu
        controller={menu.controller}
        entry={menu.subject}
        onMark={mark}
        onShowInComputers={showSpaceOf}
      />
      {spaceMenu.sheet}
      <Sheet controller={person.controller} testID="person-sheet">
        {person.subject && workspaceHandlers && (
          <PersonSheetBody
            key={person.subject.id}
            item={person.subject}
            handlers={workspaceHandlers}
            now={now}
            onClose={() => person.controller.cancel()}
          />
        )}
      </Sheet>
    </PageStack>
  );
}
