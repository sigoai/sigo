// Mobile terminal detail screen: access refusal recovery, Chat/terminal view switch, and the observer handoff.
import { loanLabel } from "@sigo/commands/lending";
import { chatAgent } from "@sigo/conversations/contract";
import { useChat } from "@sigo/conversations/headless";
import { relativePathSchema } from "@sigo/files/contract";
import { useStore } from "@sigo/state/react";
import { shownTitle, type TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useState, type ComponentProps } from "react";
import { View } from "react-native";

import { ComputerUpdateCallout } from "./account/computer-update-callout.tsx";
import { terminalScreenTitle } from "./account/space-views.ts";
import { useNetworkReconnect } from "./app-signals.ts";
import { chatClientFor, computerName } from "./chat-client.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { useEnvironmentProjection } from "./environment/environment-projection.ts";
import { AccessRefused, type AccessRefusal } from "./environment/join.ts";
import { reconnectMobileEnvironment, relayConnectionFor } from "./environment/relay.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { folderName } from "./inbox/inbox-view.ts";
import { useLoanAction, useTerminalEntry } from "./lending/lending-context.ts";
import { PageHeaderDeclaration } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { useTerminalGround } from "./platform/theme/useTerminalPalette.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";
import { sigoStyles as styles } from "./sigo-styles.ts";
import { terminalPageHeader } from "./split/terminal-page-header.tsx";
import {
  chooseTerminalView,
  terminalViewKey,
  terminalViewsStore,
} from "./storage/preferences-storage.ts";
import { TerminalAsk } from "./terminal-ask.tsx";
import { useTerminalChanges } from "./terminal-changes.tsx";
import { closeChatVisit, chatVisits } from "./terminal-chat-visit.ts";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import { terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalPlaceSubtitle, type TerminalLink, type TerminalPlace } from "./terminal-link.ts";
import { useNextWaiting, type NextUp } from "./terminal-next.tsx";
import { TerminalObserver } from "./terminal-observer.tsx";
import { forgetClosedPanes, livePaneSignature } from "./terminal-pane-input.ts";
import { useTerminalPanes } from "./terminal-panes.tsx";
import { TerminalRefused } from "./terminal-refused.tsx";
import { useTerminalSpaceName } from "./terminal-space.ts";
import {
  TerminalToolsMenu,
  useTerminalTools,
  type TerminalDestinations,
  type TerminalViewSwitch,
} from "./terminal-tools-menu.tsx";
import { chatSettingsSummary, terminalToolId, type TerminalView } from "./terminal-tools.ts";
import { ChatSettingsSheet, FormScrollView, Sheet, useSheet } from "./ui/index.ts";

export function TerminalScreen({
  link,
  title,
  place,
  active,
  resume,
  networkEpoch,
  tablet,
  headerHidden,
  visible,
  onInbox,
  onSpaces,
  onViewing,
  onOpenChanges,
  onSelectPane,
  onNext,
  now,
}: {
  link: TerminalLink;
  title: string;
  place: TerminalPlace | undefined;
  active: boolean;
  resume: number;
  networkEpoch: number;
  /** iPad split layout (no Spaces jump; the detail column bar has no back button). */
  tablet: boolean;
  /** Hide the phone bar in landscape when the keyboard is shown. */
  headerHidden: boolean;
  visible: boolean;
  /** After an answer, when nothing else waits: back to Terminals. */
  onInbox: () => void;
  /** From a terminal that cannot be opened any more: Terminals, with its computer in front. */
  onSpaces: () => void;
  onViewing: (viewing: boolean) => void;
  onOpenChanges: (title: string, path?: string) => void;
  onSelectPane: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
  /** Opens who waits next (rule A11). */
  onNext: (next: NextUp) => void;
  now: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const [refusal, setRefusal] = useState<AccessRefusal>();
  const [replyUnconfirmed, setReplyUnconfirmed] = useState(false);
  const [reauthorized, setReauthorized] = useState<EnvironmentConnection>();
  const environment = reauthorized ?? relayConnectionFor(link.service, link.environmentId);
  const draftTarget = terminalDraftTargetFromLink(link);
  // Remembered per terminal on this phone; only the switch in More changes it. A visit shows Chat once.
  const viewKey = terminalViewKey(link.reference);
  const remembered = useStore(terminalViewsStore, (views) => views[viewKey]);
  const visiting = useStore(chatVisits, (visits) => visits[viewKey] === true);
  const chosenView = visiting ? "chat" : (remembered ?? "chat");
  useEffect(() => () => closeChatVisit(viewKey), [viewKey]);
  const projection = useEnvironmentProjection(
    environment,
    active && !refusal,
    networkEpoch,
    link.reference,
  );
  const entry = useTerminalEntry(link.reference);
  // Until the computer answers, the last choice or the account's list says whether there is a Chat, so the page opens on
  // the right view instead of changing under the person.
  const chatAvailable = projection.terminal
    ? projection.terminal.state === "live" && hasChatSource(projection.terminal.program)
    : projection.state.phase === "loading" &&
      (visiting || remembered === "chat" || chatAgent(entry?.agent) !== undefined);
  // Terminal screen mounts per link; paste operations and notices stay on the screen, preserving feedback across disconnects and background switches.
  const folder = folderName(projection.terminal?.cwd ?? null);
  const [pasteNotice, setPasteNotice] = useState("");
  const accessSignal = environment.access?.signal;
  // Drafts are cleared synchronously by `mobileAccess` via `terminalDrafts.bindAccess`; reset local screen UI state here.
  const resetTransientState = useEffectEvent(() => {
    setReplyUnconfirmed(false);
    setPasteNotice("");
  });
  useEffect(() => {
    accessSignal?.addEventListener("abort", resetTransientState, { once: true });
    return () => accessSignal?.removeEventListener("abort", resetTransientState);
  }, [accessSignal]);
  // A pane that a fresh directory no longer lists has closed: drop its stored draft and send history (SIGO-716).
  const directory =
    projection.state.phase === "ready" ? projection.state.projection?.directory : undefined;
  const livePanes = livePaneSignature(directory);
  const menuEnabled =
    active && projection.state.phase === "ready" && projection.state.disconnectedAt === undefined;
  const loan = useLoanAction(entry);
  const changes = useTerminalChanges(
    environment,
    link.reference,
    projection.terminal?.cwd ?? undefined,
    menuEnabled,
  );
  const panes = useTerminalPanes({
    environment,
    reference: link.reference,
    directory,
    enabled: menuEnabled,
    onSelect: onSelectPane,
    now,
  });
  const spaceName = useTerminalSpaceName(environment, link.reference);
  const next = useNextWaiting({ agent: link.reference }, onNext);
  const network = useNetworkReconnect();
  const terminalGround = useTerminalGround();
  const computerOff = useStore(accountInboxesStore, (inboxes) =>
    inboxes.some((inbox) => inbox.computer.id === link.environmentId && !inbox.computer.online),
  );
  const program = projection.terminal?.program;
  const forgetClosed = useEffectEvent(() => {
    if (!directory) return;
    forgetClosedPanes(
      { origin: draftTarget.serviceOrigin, environmentId: draftTarget.environmentId },
      directory,
    );
  });
  useEffect(() => {
    if (livePanes !== "") forgetClosed();
  }, [livePanes]);

  async function reconnectRefused() {
    try {
      setReauthorized(await reconnectMobileEnvironment(link.service, link.environmentId));
      setRefusal(undefined);
      setAttempt((current) => current + 1);
    } catch (error) {
      if (!(error instanceof AccessRefused)) throw error;
      setRefusal(error.reason);
    }
  }

  // A terminal with a Chat source defaults to Chat and remembers the chosen view (decision 0139).
  const view: TerminalView = !chatAvailable ? "terminal" : chosenView;
  const selectView = (next: TerminalView) => {
    chooseTerminalView(link.reference, next);
    closeChatVisit(viewKey);
  };
  const accessRefusal = refusal ?? projection.state.refusal;
  const settings = useSheet();
  const chat =
    !accessRefusal && !projection.state.update && chatAvailable
      ? chatClientFor(environment).terminal(link.reference)
      : undefined;
  // TerminalChat watches rows while Chat view is mounted; in Terminal view watch status/settings/limits only (`0` rows).
  const { state: chatState } = useChat(
    chat,
    view === "terminal" && active && chat !== undefined ? 0 : undefined,
  );

  // The words of the row that was opened stay until this phone knows the Space.
  const subtitleOf = (shown: TerminalPlace | undefined) =>
    entry?.loan
      ? loanLabel(entry.loan)
      : (spaceName ??
        terminalPlaceSubtitle(shown, link.reference.terminalId, link.reference.coreId));
  if (accessRefusal) {
    return (
      <View style={styles.screen}>
        <PageHeaderDeclaration
          header={terminalPageHeader({
            title: shownTitle(title),
            subtitle: subtitleOf(place),
            reference: link.reference,
          })}
        />
        <TerminalRefused
          refusal={accessRefusal}
          pasteNotice={pasteNotice}
          onReconnect={reconnectRefused}
        />
      </View>
    );
  }

  if (projection.state.update) {
    return (
      <View style={styles.screen}>
        <PageHeaderDeclaration
          header={terminalPageHeader({
            title: shownTitle(title),
            subtitle: subtitleOf(place),
            reference: link.reference,
          })}
        />
        <FormScrollView contentContainerClassName="gap-3 p-4">
          <ComputerUpdateCallout
            environment={environment}
            update={projection.state.update}
            testID="terminal-update-required"
          />
        </FormScrollView>
      </View>
    );
  }

  const hasSettings =
    chatState !== undefined &&
    (chatState.status.settings.length > 0 || chatState.status.limits !== undefined);
  const settingsSummary = chatState ? chatSettingsSummary(chatState.status.settings) : undefined;
  const viewTitle = terminalScreenTitle({
    terminal: projection.terminal,
    inboxTitle: entry?.title,
    fallbackTitle: title,
    terminalId: link.reference.terminalId,
  });
  const shownPlace = folder ? { ...place, folder } : place;
  const destinations: TerminalDestinations = {
    changes: {
      count:
        changes.snapshot?.isGitRepo && !changes.snapshot.unavailable && !changes.snapshot.truncated
          ? changes.snapshot.summary.fileCount
          : undefined,
      open: () => onOpenChanges(viewTitle),
    },
    ...(hasSettings && {
      settings: {
        summary: settingsSummary,
        open: () => void settings.present(),
      },
    }),
    panes: panes.menu,
    loan,
  };
  const pageHeader = terminalPageHeader({
    title: viewTitle,
    subtitle: subtitleOf(shownPlace),
    hidden: headerHidden,
    reference: link.reference,
    program: projection.terminal?.program,
    ground: view === "terminal" && terminalGround ? "terminal" : undefined,
  });
  const content =
    view === "chat" ? (
      <TerminalChatPage
        href={link.href}
        terminalId={terminalToolId(link.reference, projection.state?.projection)}
        selectView={selectView}
        environment={environment}
        reference={link.reference}
        draftTarget={draftTarget}
        program={projection.terminal?.program}
        cwd={projection.terminal?.cwd}
        active={active}
        tablet={tablet}
        now={now}
        next={next}
        onHome={onInbox}
        onViewing={onViewing}
        pageHeader={pageHeader}
        destinations={destinations}
        onOpenChanges={(file) => {
          const rootPath = changes.root?.rootPath;
          const cwd = projection.terminal?.cwd;
          const absolute = file?.startsWith("/") ? file : cwd ? `${cwd}/${file}` : undefined;
          const prefix = rootPath?.endsWith("/") ? rootPath : rootPath ? `${rootPath}/` : undefined;
          const relative =
            file && prefix && absolute?.startsWith(prefix)
              ? absolute.slice(prefix.length)
              : undefined;
          const path = relativePathSchema.safeParse(relative);
          onOpenChanges(viewTitle, path.success ? path.data : undefined);
        }}
      />
    ) : (
      <TerminalObserver
        // Keep key and mount across backgrounding and reconnects: preserve the last native terminal frame until the new generation's first frame is ready.
        active={active}
        link={link}
        environment={environment}
        environmentState={projection.state}
        replyUnconfirmed={replyUnconfirmed}
        setReplyUnconfirmed={setReplyUnconfirmed}
        clipboardFeedback={{
          pasteNotice,
          setPasteNotice,
        }}
        pageHeader={pageHeader}
        viewSwitch={chatAvailable ? { current: "terminal", onSelect: selectView } : undefined}
        destinations={destinations}
        computer={computerName(environment)}
        agent={program?.agent ? program.name : undefined}
        shell={program && program.key === "shell"}
        reach={!network.online ? "no-internet" : computerOff ? "computer-offline" : undefined}
        ask={
          <TerminalAsk
            service={link.service}
            reference={link.reference}
            live={active && chatAvailable}
            next={next}
            onHome={onInbox}
          />
        }
        onHome={onInbox}
        onSpaces={onSpaces}
        onViewing={onViewing}
        tablet={tablet}
        headerHidden={headerHidden}
        visible={visible}
        // Computers sign in via account delegation; show the reason when refused.
        onAccessRequired={(reason = "grant_rejected") => {
          if (environment.access)
            void clearMobileEnvironment(environment.access, new AccessRefused(reason));
          setRefusal(reason);
        }}
        onRetry={() => {
          projection.reconnectNow();
          setAttempt((current) => current + 1);
        }}
        reconnectToken={attempt + resume + networkEpoch}
      />
    );
  return (
    <>
      {content}
      {panes.content}
      <Sheet controller={settings} testID="chat-settings-sheet">
        {chatState && <ChatSettingsSheet chat={chat} state={chatState} onClose={settings.cancel} />}
      </Sheet>
    </>
  );
}

function TerminalChatPage({
  href,
  terminalId,
  pageHeader,
  selectView,
  destinations,
  ...page
}: Omit<ComponentProps<typeof TerminalChat>, "pageHeader"> & {
  readonly href: string;
  readonly terminalId: string | undefined;
  readonly pageHeader: PageHeader;
  readonly selectView: TerminalViewSwitch["onSelect"];
  readonly destinations: TerminalDestinations;
}) {
  const tools = useTerminalTools({
    href,
    terminalId,
    viewSwitch: { current: "chat", onSelect: selectView },
    destinations,
  });

  return (
    <View style={styles.screen}>
      {pageHeader.hidden ? (
        <View className="min-h-11 flex-row items-center justify-end px-4">
          <TerminalToolsMenu tools={tools} />
        </View>
      ) : (
        tools.feedback && <View className="flex-row justify-end px-4">{tools.feedback}</View>
      )}
      {tools.sheet}
      <TerminalChat {...page} pageHeader={{ ...pageHeader, right: [tools.barItem] }} />
    </View>
  );
}
