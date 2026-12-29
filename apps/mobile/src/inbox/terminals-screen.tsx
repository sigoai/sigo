// The first page of the iPhone (board PhoneTerminals, decision 0234): every agent on every computer, in the order of
// what it waits for. Android and the iPad sidebar still show `InboxScreen`.
import type { InboxEntry, InboxTerminal } from "@sigo/terminals/contract";
import type { WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { NoComputerGuide } from "../account/no-computer-guide.tsx";
import { DevRelayTiming } from "../environment/relay-timing.tsx";
import { settingsHeaderItem } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import {
  Callout,
  ChoiceSheet,
  Sheet,
  TitleSwitcher,
  useSheet,
  useSheetWith,
  type ChoiceOption,
} from "../ui/index.ts";
import { ComputerUnreachable } from "./computer-unreachable.tsx";
import { EntryMenu, type EntryMenuChoice } from "./entry-menu.tsx";
import { InboxLocalTasks } from "./inbox-local-tasks.tsx";
import { InboxPushRegistration } from "./inbox-push-registration.tsx";
import type { InboxScreenProps } from "./inbox-screen.tsx";
import type { InboxComputersState } from "./inbox-visibility.ts";
import { PersonSheetBody } from "./person-sheet.tsx";
import { QuickReply } from "./quick-reply.tsx";
import type { TerminalRowContext } from "./terminal-row.tsx";
import { TerminalsGroups } from "./terminals-groups.tsx";
import { Blank, Loading, Note } from "./terminals-notes.tsx";
import { terminalsSpaceStore } from "./terminals-space-store.ts";
import { noConnectionNote } from "./terminals-view.ts";
import { useInboxActions } from "./use-inbox-actions.ts";
import { useInboxVerificationState } from "./use-inbox-verification-state.ts";
import { useNow } from "./use-now.ts";
import { TerminalLayouts } from "./use-terminal-spaces.tsx";
import { useTerminals } from "./use-terminals.ts";

const ALL = "all";
const ALL_SPACES = "All Spaces";
const NONE: readonly never[] = [];

export type TerminalsScreenProps = Pick<
  InboxScreenProps,
  | "service"
  | "inboxes"
  | "feed"
  | "live"
  | "onRetry"
  | "initialVerification"
  | "openTerminal"
  | "showInSpaces"
  | "onSettings"
  | "localTasks"
  | "onOpenBot"
  | "workspaceItems"
  | "workspaceNotifications"
  | "workspaceHandlers"
> & {
  readonly computersState: InboxComputersState;
  /** When the list of computers was last read; 0 when it never was. */
  readonly readAt: number;
};

export function TerminalsScreen({
  service,
  inboxes,
  feed,
  live,
  computersState,
  readAt,
  onRetry,
  initialVerification,
  openTerminal,
  showInSpaces,
  onSettings,
  localTasks = NONE,
  onOpenBot,
  workspaceItems = NONE,
  workspaceNotifications = NONE,
  workspaceHandlers,
}: TerminalsScreenProps) {
  const now = useNow();
  const { scrollProps } = usePageScrolled();
  const [markFailed, setMarkFailed] = useState(false);
  const menu = useSheetWith<InboxEntry, EntryMenuChoice>();
  const person = useSheetWith<WorkspaceInboxItem>();
  const spaceSheet = useSheet<string>();
  const { verification, replying, setReplying } = useInboxVerificationState({
    service,
    inboxes,
    feed,
    initialVerification,
    openTerminal,
  });
  const terminals = useTerminals({
    service,
    inboxes,
    computersState,
    localTasks,
    people: workspaceItems,
    notifications: workspaceNotifications,
  });
  const { view, chosen, computers, still, hasRows, loading } = terminals;
  const { isConnected, decide, mark, open, quickReply, placeOf } = useInboxActions({
    service,
    feed,
    inboxes,
    verification,
    openTerminal,
    showInSpaces,
    onInlineReply: undefined,
    computers,
    setReplying,
    setMarkFailed,
  });

  const nameOf = (environmentId: string) => computers.get(environmentId)?.name ?? "";
  const showEntryInSpaces = ({ reference: { environmentId } }: InboxEntry) =>
    showInSpaces({ id: environmentId, name: nameOf(environmentId) });
  const retryAll = () => {
    computersState.onRetry();
    for (const { computer } of inboxes) onRetry(computer.id);
  };
  const context: TerminalRowContext = {
    service,
    now,
    live,
    busy: verification.verifying,
    reachOf: terminals.reachOf,
    spaceOf: terminals.spaceOf,
    inSpace: chosen !== undefined,
    onOpen: open,
    onOpenShell: ({ reference, title }: InboxTerminal) => {
      if (isConnected(reference)) openTerminal(reference, title);
    },
    onMark: mark,
    onQuickReply: quickReply,
    onMenu: (entry) => void menu.present(entry),
  };

  const place = chosen?.name ?? ALL_SPACES;
  const options: ChoiceOption<string>[] = [
    { value: ALL, label: ALL_SPACES },
    ...terminals.spaces.map(({ key, name, environmentId }, at) => ({
      value: key,
      label: name,
      ...(inboxes.length > 1 && { description: nameOf(environmentId) }),
      testID: `terminals-space-${at}`,
    })),
  ];
  const { accountName, onConfirmDevice } = computersState;
  const noComputer = !hasRows && !loading && inboxes.length === 0;
  const guide =
    noComputer && !computersState.failed && accountName !== undefined && onConfirmDevice
      ? { name: accountName, onConfirmDevice }
      : undefined;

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
    if (terminals.refused.length > 0) return null;
    if (terminals.unreachable)
      return (
        <Blank
          title="No computer can be reached"
          text="Spaces shows what is wrong with each of them."
          onRetry={retryAll}
        />
      );
    return (
      <Blank
        art
        title="Nothing is running"
        text="Start an agent on your computer, and it shows up here."
      />
    );
  }

  const awaySpace = chosen && !still && terminals.reachOf(chosen.environmentId) === "away";
  return (
    <PageStack
      header={{
        title: "",
        leadingView: (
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
            onPress={() => void spaceSheet.present()}
            testID="terminals-switcher"
          />
        ),
        right: [{ ...settingsHeaderItem(onSettings, "inbox-settings"), glass: false }],
      }}
    >
      <ScrollView
        {...(guide && { className: "bg-surface-grouped" })}
        {...scrollProps}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
        testID="terminals-screen"
      >
        {still && hasRows && <Note>{noConnectionNote(readAt || null, now)}</Note>}
        {awaySpace && (
          <Note>{`${nameOf(chosen.environmentId)} is offline. Its agents keep running.`}</Note>
        )}
        <Notices
          notice={verification.notice}
          markFailed={markFailed}
          refused={terminals.refused}
          onRetry={onRetry}
        />
        {!chosen && onOpenBot && (
          <InboxLocalTasks service={service} waiting={localTasks} now={now} onOpenBot={onOpenBot} />
        )}
        {hasRows ? (
          <TerminalsGroups
            view={view}
            context={context}
            approvals={chosen ? NONE : terminals.approvals}
            onApprovalDecision={decide}
            people={chosen ? NONE : workspaceItems}
            onPerson={(item) => void person.present(item)}
            notifications={chosen ? NONE : workspaceNotifications}
            handlers={workspaceHandlers}
            shells={chosen ? NONE : terminals.shells}
          />
        ) : (
          empty()
        )}
        {inboxes.length > 0 && !loading && (
          // Its own margin is 16, and the rows of this page start at 20.
          <View className="px-[4px]">
            <InboxPushRegistration service={service} inboxes={inboxes} />
          </View>
        )}
        {__DEV__ && inboxes.length === 1 && inboxes[0] && (
          <DevRelayTiming environmentId={inboxes[0].computer.id} />
        )}
      </ScrollView>
      <TerminalLayouts service={service} inboxes={inboxes} live={live} />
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
          onShowInComputers={() => showEntryInSpaces(replying.entry)}
        />
      )}
      <EntryMenu
        controller={menu.controller}
        entry={menu.subject}
        onMark={mark}
        onShowInComputers={showEntryInSpaces}
      />
      <Sheet controller={spaceSheet} testID="terminals-spaces">
        <ChoiceSheet
          title="Spaces"
          testID="terminals-space"
          value={chosen?.key ?? ALL}
          options={options}
          onSelect={(value) => {
            terminalsSpaceStore.setState({ chosen: value === ALL ? undefined : value });
            spaceSheet.confirm(value);
          }}
        />
      </Sheet>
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

function Notices({
  notice,
  markFailed,
  refused,
  onRetry,
}: {
  readonly notice: { readonly text: string; readonly failed: boolean } | undefined;
  readonly markFailed: boolean;
  readonly refused: ReturnType<typeof useTerminals>["refused"];
  readonly onRetry: (environmentId: string) => void;
}) {
  if (!notice && !markFailed && refused.length === 0) return null;
  return (
    <View className="gap-3 px-[20px] py-[10px]">
      {notice && (
        <Callout
          tone={notice.failed ? "destructive" : "accent"}
          alert={notice.failed}
          testID="inbox-notice"
        >
          {notice.text}
        </Callout>
      )}
      {markFailed && (
        <Callout tone="destructive" alert testID="inbox-mark-failed">
          Could not save. Please try again.
        </Callout>
      )}
      {refused.map(({ computer, reason }) => (
        <ComputerUnreachable
          key={computer.id}
          name={computer.name}
          reason={reason}
          onRetry={() => onRetry(computer.id)}
          testID={`inbox-refused-${computer.id}`}
        />
      ))}
    </View>
  );
}
