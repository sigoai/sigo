// The first page (board PhoneTerminals, decision 0234): every agent on every computer, in the order of what it waits
// for. The name in the bar opens the Spaces; with one of them in front, the page is that Space.
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useState } from "react";

import { ComputerAccessBody } from "../account/computer-access-body.tsx";
import { NoComputerGuide } from "../account/no-computer-guide.tsx";
import type { Computer } from "../account/use-computers.ts";
import { DevRelayTiming } from "../environment/relay-timing.tsx";
import type { PageHeaderItem } from "../page-header/page-header.ts";
import { PageScroll } from "../page-header/page-scroll.tsx";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Sheet, TitleSwitcher, useSheet, useSheetWith } from "../ui/index.ts";
import type { TaskWaiting } from "../workspaces/task-waiting.ts";
import type { AccountInboxFeed, ComputerInbox } from "./account-inbox-feed.ts";
import { ComputerFeeds } from "./computer-feeds.tsx";
import { EntryMenu, type EntryMenuChoice } from "./entry-menu.tsx";
import type { InboxComputersState } from "./inbox-visibility.ts";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import { NotifyOffer } from "./notify-offer.tsx";
import { PersonSheetBody } from "./person-sheet.tsx";
import { PlaceSheets } from "./place-sheets.tsx";
import { QuickReply } from "./quick-reply.tsx";
import { useSpaceMenu } from "./space-menu.tsx";
import type { TerminalRowContext } from "./terminal-row.tsx";
import { TerminalsGroups } from "./terminals-groups.tsx";
import { Blank, Loading, Note } from "./terminals-notes.tsx";
import { DeviceRequests, Notices } from "./terminals-notices.tsx";
import { chooseSpace, showComputer } from "./terminals-space-store.ts";
import { noConnectionNote, outsideKey } from "./terminals-view.ts";
import { useInboxActions } from "./use-inbox-actions.ts";
import { useInboxVerificationState } from "./use-inbox-verification-state.ts";
import type { InboxVerification } from "./use-inbox-verification.ts";
import { useNow } from "./use-now.ts";
import { useTerminals } from "./use-terminals.ts";

const ALL_SPACES = "All Spaces";
const NONE: readonly never[] = [];

export interface TerminalsScreenProps {
  readonly service: URL;
  readonly inboxes: readonly ComputerInbox[];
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
  /** When the list of computers was last read; 0 when it never was. */
  readonly readAt: number;
  /** The computer that the phone may ask for access. */
  readonly foreground: string | undefined;
  readonly networkEpoch: number;
  readonly onSettings: () => void;
  /** Starts something new: the `+` in the bar. */
  readonly onNew: () => void;
  readonly onOpenChanges: (reference: TerminalReference, title: string) => void;
  /** Android has Search in the bar; the iPhone has it beside the tabs. */
  readonly onSearch?: (() => void) | undefined;
}

export function TerminalsScreen({
  service,
  inboxes,
  feed,
  live,
  computers: account = NONE,
  computersState,
  readAt,
  foreground,
  networkEpoch,
  onRetry,
  initialVerification,
  openTerminal,
  onOpenChanges,
  onSettings,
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
  const spaceSheet = useSheet<() => void>();
  const { verification, replying, setReplying } = useInboxVerificationState({
    service,
    inboxes,
    feed,
    initialVerification,
    openTerminal,
  });
  const terminals = useTerminals({
    inboxes,
    computers: account,
    computersState,
    people: workspaceItems,
    waitingCount: workspaceWaiting?.count ?? 0,
    notifications: workspaceNotifications,
    now,
  });
  const { view, chosen, computers, still, hasRows, loading, locked, reachOf } = terminals;
  const showSpaceOf = (entry: InboxEntry) => {
    const { environmentId } = entry.reference;
    chooseSpace(terminals.spaceOf(entry)?.key ?? outsideKey(environmentId), environmentId);
  };
  const { isConnected, decide, mark, open, quickReply, placeOf } = useInboxActions({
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
    live,
    busy: verification.verifying,
    reachOf,
    spaceOf: terminals.spaceOf,
    inSpace: chosen !== undefined,
    selected,
    onOpen: open,
    onOpenShell: ({ reference, name, place }) => {
      if (isConnected(reference)) openTerminal(reference, name, place);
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
  // With nothing else to show, what the computer needs is the page itself.
  const inPage = !hasRows && !loading && !still && !guide && !chosen ? locked : undefined;
  const oldNote = still ? noConnectionNote(readAt || null, now) : undefined;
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

  const switcher = (
    <TitleSwitcher
      title={place}
      accessibilityLabel={[
        place,
        terminals.waitsElsewhere && "something needs you in another Space",
        "choose a Space",
      ]
        .filter(Boolean)
        .join(", ")}
      waits={terminals.waitsElsewhere}
      onPress={() =>
        void spaceSheet
          .present()
          .then((outcome) => outcome.status === "confirmed" && outcome.value())
      }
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
            glass: false,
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
      glass: false,
      onPress: onNew,
    },
  ];
  return (
    <PageStack
      header={{
        title: "",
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
        {hasRows ? (
          <TerminalsGroups
            view={view}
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
      <PlaceSheets
        service={service}
        spaces={spaceSheet}
        computers={account}
        groups={terminals.groups}
        chosen={chosen}
        loading={!computersState.loaded && !computersState.failed}
        note={oldNote}
        live={live}
        networkEpoch={networkEpoch}
        accountName={accountName ?? ""}
        inPage={inPage?.id}
        onRetry={(id) => (id === undefined ? retryAll() : onRetry(id))}
        onConfirmDevice={() => onConfirmDevice?.()}
        onSettings={onSettings}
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
