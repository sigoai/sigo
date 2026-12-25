import { CHAT_AGENTS } from "@sigo/conversations/contract";
import { useChat } from "@sigo/conversations/headless";
import type { ProjectedTerminalProgram } from "@sigo/environment/contract";
import { chatFileSearch, chatImageReadBytes } from "@sigo/files/client";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent } from "react";
import { Platform } from "react-native";
import { fromByteArray } from "react-native-quick-base64";

import { chatClientFor, computerName } from "./chat-client.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { filesClientFor } from "./files-channel.ts";
import { onHardwareDigit, useHardwareKeyboard } from "./hardware-keyboard.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import {
  folderName,
  nextWaiting,
  terminalPlace,
  tileLetter,
  tileName,
} from "./inbox/inbox-view.ts";
import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { useChatPictures } from "./terminal-chat-pictures.tsx";
import { useTerminalDraft, type TerminalDraftTarget } from "./terminal-drafts.ts";
import type { TerminalPlace } from "./terminal-link.ts";
import { ChatThread, InitialTile, initialTileTone } from "./ui/index.ts";

// Chat of an agent's terminal on a phone and a tablet: the state from the computer's ChatService (ADR-0102), and what
// only this device has: the draft, the pictures for it, and what else waits for the person.

/** How many of the newest rows come first. */
const PHONE_ROWS = 30;
const TABLET_ROWS = 100;

/** The agent of a terminal's program, when Sigo can show its conversation. */
function chatAgentOf(program: ProjectedTerminalProgram | undefined) {
  // The program table resolves the reported app (`claude-code`, `codex`) to its key; `agent` says the agent
  // reported it.
  return program?.agent === true
    ? CHAT_AGENTS.find((agent) => agent.program === program.key)
    : undefined;
}

/** Whether a terminal's agent has a Chat view. */
export function hasChatSource(program: ProjectedTerminalProgram | undefined): boolean {
  return chatAgentOf(program) !== undefined;
}

export function TerminalChat({
  environment,
  reference,
  draftTarget,
  program,
  cwd,
  active,
  tablet,
  now,
  pageHeader,
  onOpenChanges,
  onOpenTerminal,
  onHome,
  onViewing,
}: {
  readonly environment: EnvironmentConnection;
  readonly reference: TerminalReference;
  /** Draft identity including service origin and Environment ID for scoped in-memory storage. */
  readonly draftTarget: TerminalDraftTarget;
  readonly program?: ProjectedTerminalProgram | undefined;
  /** The terminal's working folder: `@` mentions are relative to it. */
  readonly cwd?: string | null | undefined;
  /** On the screen, with the app in the foreground: the conversation is followed only then. */
  readonly active: boolean;
  readonly tablet: boolean;
  readonly now: number;
  /** Native bar description (title, place subtitle, and More), declared to the stack host while mounted. */
  readonly pageHeader?: PageHeader | undefined;
  readonly onOpenChanges?: ((file?: string) => void) | undefined;
  /** Opens another terminal that waits for the person. */
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
  readonly onHome: () => void;
  /** Reading this terminal's conversation counts as viewing it, like the terminal view's live frame. */
  readonly onViewing?: ((viewing: boolean) => void) | undefined;
}) {
  usePageHeader(pageHeader);
  const chat = chatClientFor(environment).terminal(reference);
  const snapshot = useChat(chat, active ? (tablet ? TABLET_ROWS : PHONE_ROWS) : undefined);
  const accessSignal = environment.access?.signal;
  const [draft, setDraft] = useTerminalDraft(draftTarget, "chat", { accessSignal });
  const { pictures, sheet } = useChatPictures({
    chat,
    enabled: snapshot.connection === "live" && snapshot.state?.mayType === true,
    accessSignal,
  });
  const inboxes = useStore(accountInboxesStore, (stored) => stored);
  const own = inboxes.find(({ computer }) => computer.id === reference.environmentId);
  const waiting = nextWaiting(inboxes, reference);
  const keyboard = useHardwareKeyboard();

  const viewing = active && snapshot.state !== undefined;
  const reportViewing = useEffectEvent((value: boolean) => onViewing?.(value));
  useEffect(() => {
    reportViewing(viewing);
    return () => reportViewing(false);
  }, [viewing]);

  return (
    <>
      <ChatThread
        chat={chat}
        snapshot={snapshot}
        computer={computerName(environment)}
        offline={own?.computer.online === false}
        agentName={chatAgentOf(program)?.name ?? "the agent"}
        now={now}
        folder={folderName(cwd ?? null)}
        draft={draft}
        onDraftChange={setDraft}
        pictures={pictures}
        readPicture={async (path, signal) => {
          const read = await chatImageReadBytes(filesClientFor(environment), reference)(
            path,
            signal,
          );
          return read ? `data:${read.mime};base64,${fromByteArray(read.bytes)}` : null;
        }}
        searchFiles={chatFileSearch(filesClientFor(environment), reference, cwd ?? undefined)}
        onOpenChanges={onOpenChanges}
        next={
          waiting && {
            name: waiting.title,
            question: waiting.permission?.question ?? waiting.message ?? "",
            mark: (
              <InitialTile letter={tileLetter(waiting)} tone={initialTileTone(tileName(waiting))} />
            ),
            onOpen: () =>
              onOpenTerminal(
                waiting.reference,
                waiting.title,
                terminalPlace(
                  waiting,
                  inboxes.find(({ computer }) => computer.id === waiting.reference.environmentId)
                    ?.computer.name,
                ),
              ),
          }
        }
        // On a tablet, Home stays beside the conversation.
        onHome={tablet ? undefined : onHome}
        numberKeys={tablet && keyboard && Platform.OS === "ios" ? onHardwareDigit : undefined}
      />
      {sheet}
    </>
  );
}
