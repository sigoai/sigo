// Mobile terminal detail screen: access refusal recovery, Chat/terminal view switch, and the observer handoff.
import { useNeedsTerminalDetour } from "@sigo/conversations/headless";
import { relativePathSchema } from "@sigo/files/contract";
import { useStore } from "@sigo/state/react";
import { shownTitle, type TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState, type ComponentProps } from "react";
import { Platform, View } from "react-native";

import { ComputerUpdateCallout, refusalMessages } from "./account/computer-screen.tsx";
import { conversationsClientFor } from "./conversations-channel.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { useEnvironmentProjection } from "./environment/environment-projection.ts";
import { AccessRefused, type AccessRefusal } from "./environment/join.ts";
import { reconnectMobileEnvironment, relayConnectionFor } from "./environment/relay.ts";
import { useNow, type InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { folderName } from "./inbox/inbox-view.ts";
import { QuickReply } from "./inbox/quick-reply.tsx";
import { PageHeaderDeclaration } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";
import { sigoStyles as styles } from "./sigo-styles.ts";
import { terminalPageHeader } from "./split/terminal-page-header.tsx";
import {
  chooseTerminalView,
  terminalViewKey,
  terminalViewsStore,
} from "./storage/preferences-storage.ts";
import { useTerminalChanges } from "./terminal-changes.tsx";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import { terminalPlaceSubtitle, type TerminalLink, type TerminalPlace } from "./terminal-link.ts";
import { TerminalObserver } from "./terminal-observer.tsx";
import { forgetClosedPanes, livePaneSignature } from "./terminal-pane-input.ts";
import { useTerminalPanes } from "./terminal-panes.tsx";
import {
  TerminalToolsMenu,
  useTerminalTools,
  type TerminalDestinations,
  type TerminalViewSwitch,
} from "./terminal-tools-menu.tsx";
import { terminalToolId, type TerminalView } from "./terminal-tools.ts";
import { Button, Callout, FormScrollView } from "./ui/index.ts";

export function TerminalScreen({
  link,
  title,
  place,
  active,
  resume,
  networkEpoch,
  fromInbox,
  tablet,
  headerHidden,
  visible,
  onInbox,
  onSpaces,
  onViewing,
  keyboardInput,
  onOpenChanges,
  onSelectPane,
  now,
}: {
  link: TerminalLink;
  title: string;
  place: TerminalPlace | undefined;
  active: boolean;
  resume: number;
  networkEpoch: number;
  fromInbox: boolean;
  /** iPad split layout (no phone key bar or Spaces jump; the detail column bar has no back button). */
  tablet: boolean;
  /** Hide the phone bar in landscape when the keyboard is shown. */
  headerHidden: boolean;
  visible: boolean;
  /** Chat view RequestCard "N more" jump: clears the detail stack and switches to Inbox. */
  onInbox: () => void;
  /** Disconnected / identity-mismatch banner recovery action: clears the detail stack and switches to Spaces. */
  onSpaces: () => void;
  onViewing: (viewing: boolean) => void;
  /** iPad split layout: terminal view receives hardware keyboard directly; first keypress triggers implicit take control. */
  keyboardInput: boolean;
  onOpenChanges: (title: string, path?: string) => void;
  onSelectPane: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
  now: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const [refusal, setRefusal] = useState<AccessRefusal>();
  const [replyUnconfirmed, setReplyUnconfirmed] = useState(false);
  const [reauthorized, setReauthorized] = useState<EnvironmentConnection>();
  const environment = reauthorized ?? relayConnectionFor(link.service, link.environmentId);
  const draftTarget = terminalDraftTargetFromLink(link);
  // Remembered per terminal on this phone; Chat until a view is chosen.
  const chosenView =
    useStore(terminalViewsStore, (views) => views[terminalViewKey(link.reference)]) ?? "chat";
  const projection = useEnvironmentProjection(
    environment,
    active && !refusal,
    networkEpoch,
    link.reference,
  );
  const chatAvailable =
    projection.terminal?.state === "live" &&
    hasChatSource(projection.terminal.program, projection.terminal.chatHook === true);
  const detour = useNeedsTerminalDetour(
    active && chatAvailable ? conversationsClientFor(environment) : undefined,
    link.reference,
    active && chatAvailable && chosenView === "chat",
  );
  // Terminal screen mounts per link; paste operations and notices stay on the screen, preserving feedback across disconnects and background switches.
  const latestPaste = useRef<TerminalClipboardOperation | undefined>(undefined);
  const folder = folderName(projection.terminal?.cwd ?? null);
  const [pasteNotice, setPasteNotice] = useState("");
  const accessSignal = environment.access?.signal;
  // Drafts are cleared synchronously by `mobileAccess` via `terminalDrafts.bindAccess`; reset local screen UI state here.
  const resetTransientState = useEffectEvent(() => {
    setReplyUnconfirmed(false);
    setPasteNotice("");
    detour.clear();
    latestPaste.current = undefined;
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
    Platform.OS === "ios" &&
    active &&
    projection.state.phase === "ready" &&
    projection.state.disconnectedAt === undefined;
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
      if (error instanceof AccessRefused) setRefusal(error.reason);
    }
  }

  const accessRefusal = refusal ?? projection.state.refusal;
  if (accessRefusal) {
    const subtitle = terminalPlaceSubtitle(place, link.reference.address, link.reference.coreId);
    return (
      <View style={styles.screen}>
        <PageHeaderDeclaration header={terminalPageHeader({ title, subtitle })} />
        <FormScrollView contentContainerClassName="p-4 gap-3">
          <Callout tone="destructive" alert testID="terminal-refused">
            {refusalMessages[accessRefusal]}
          </Callout>
          {pasteNotice && (
            <Callout tone="warning" alert testID="terminal-paste-notice">
              {pasteNotice}
            </Callout>
          )}
          <Button variant="ghost" onPress={() => void reconnectRefused()}>
            Reconnect
          </Button>
        </FormScrollView>
      </View>
    );
  }

  if (projection.state.updateAction) {
    const subtitle = terminalPlaceSubtitle(place, link.reference.address, link.reference.coreId);
    return (
      <View style={styles.screen}>
        <PageHeaderDeclaration header={terminalPageHeader({ title, subtitle })} />
        <FormScrollView contentContainerClassName="p-4 gap-3">
          <ComputerUpdateCallout
            action={projection.state.updateAction}
            testID="terminal-update-required"
          />
        </FormScrollView>
      </View>
    );
  }

  // A terminal with a Chat source defaults to Chat and remembers the chosen view (decision 0139).
  const view: TerminalView = !chatAvailable || detour.active ? "terminal" : chosenView;
  const selectView = (next: TerminalView) => {
    detour.clear();
    chooseTerminalView(link.reference, next);
  };
  const viewTitle =
    projection.terminal?.name || shownTitle(projection.terminal?.title ?? "") || title;
  const shownPlace = folder ? { ...place, folder } : place;
  const destinations: TerminalDestinations = {
    changes: {
      count:
        changes.snapshot?.isGitRepo && !changes.snapshot.unavailable && !changes.snapshot.truncated
          ? changes.snapshot.summary.fileCount
          : undefined,
      open: () => onOpenChanges(viewTitle),
    },
    panes: panes.menu,
  };
  const subtitle = terminalPlaceSubtitle(shownPlace, link.reference.address, link.reference.coreId);
  const pageHeader = terminalPageHeader({
    title: viewTitle,
    subtitle,
    hidden: headerHidden,
    panes: panes.dots,
  });
  const content =
    view === "chat" ? (
      <TerminalChatPage
        href={link.href}
        terminalId={terminalToolId(link.reference, projection.state?.projection)}
        place={shownPlace}
        selectView={selectView}
        onNeedsTerminalOpen={detour.enter}
        environment={environment}
        reference={link.reference}
        draftTarget={draftTarget}
        cwd={projection.terminal?.cwd}
        active={active}
        onInbox={onInbox}
        onViewing={onViewing}
        pageHeader={pageHeader}
        destinations={destinations}
        onOpenDiff={
          Platform.OS === "ios"
            ? (file) => {
                const rootPath = changes.root?.rootPath;
                const cwd = projection.terminal?.cwd;
                const absolute = file.startsWith("/") ? file : cwd ? `${cwd}/${file}` : undefined;
                const prefix = rootPath?.endsWith("/")
                  ? rootPath
                  : rootPath
                    ? `${rootPath}/`
                    : undefined;
                const relative =
                  prefix && absolute?.startsWith(prefix)
                    ? absolute.slice(prefix.length)
                    : undefined;
                const path = relativePathSchema.safeParse(relative);
                onOpenChanges(viewTitle, path.success ? path.data : undefined);
              }
            : undefined
        }
      />
    ) : (
      <TerminalObserver
        // Keep key and mount across backgrounding and reconnects: preserve the last native terminal frame until the new generation's first frame is ready.
        active={active}
        link={link}
        environment={environment}
        environmentState={projection.state}
        place={shownPlace}
        hint={fromInbox ? "Check the request in the terminal before sending a reply." : undefined}
        replyUnconfirmed={replyUnconfirmed}
        setReplyUnconfirmed={setReplyUnconfirmed}
        clipboardFeedback={{
          pasteNotice,
          setPasteNotice,
          isCurrentPaste: (paste) => latestPaste.current === paste,
          rememberPaste: (paste) => {
            latestPaste.current = paste;
          },
        }}
        pageHeader={pageHeader}
        viewSwitch={chatAvailable ? { current: "terminal", onSelect: selectView } : undefined}
        destinations={destinations}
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
        keyboardInput={keyboardInput}
      />
    );
  return (
    <>
      {content}
      {panes.content}
    </>
  );
}

function TerminalChatPage({
  href,
  terminalId,
  place,
  pageHeader,
  selectView,
  onNeedsTerminalOpen,
  destinations,
  ...chat
}: Omit<
  ComponentProps<typeof TerminalChat>,
  "pageHeader" | "onTerminal" | "onNeedsTerminalOpen"
> & {
  readonly href: string;
  readonly terminalId: string | undefined;
  readonly place: TerminalPlace | undefined;
  readonly pageHeader: PageHeader;
  readonly selectView: TerminalViewSwitch["onSelect"];
  readonly onNeedsTerminalOpen: () => void;
  readonly destinations: TerminalDestinations;
}) {
  const tools = useTerminalTools({
    address: chat.reference.address,
    coreId: chat.reference.coreId,
    href,
    terminalId,
    folder: place?.folder,
    computer: place?.computer,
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
      <TerminalChat
        {...chat}
        pageHeader={{ ...pageHeader, right: [tools.barItem] }}
        onTerminal={() => selectView("terminal")}
        onNeedsTerminalOpen={onNeedsTerminalOpen}
      />
    </View>
  );
}

/** Inline quick reply inside the iPad split right pane (long-pressing Inbox in wide windows does not open a modal sheet). */
export function InlineReplyPanel({
  service,
  reply,
  onClose,
  onOpenTerminal,
}: {
  service: URL;
  reply: InlineQuickReply;
  onClose: () => void;
  onOpenTerminal: () => void;
}) {
  const now = useNow();
  return (
    <QuickReply
      key={JSON.stringify(reply.request)}
      inline
      service={service}
      feed={reply.feed}
      entry={reply.entry}
      request={reply.request}
      computerName={reply.computerName}
      now={now}
      onClose={onClose}
      onOpenTerminal={onOpenTerminal}
      onMark={reply.onMark}
      onShowInSpaces={() => {
        onClose();
        reply.onShowInSpaces();
      }}
    />
  );
}
