import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { WorkspaceInboxMention, WorkspaceInboxOutput } from "@sigo/workspaces/contract";
import { EMPTY_WORKSPACE_INBOX, workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { cn } from "../../ui/index.ts";
import { usePageOnScreen } from "../desktop-host/page-on-screen.ts";
import {
  isEditableShortcutTarget,
  useOpenWorkspaceMentions,
  useOptionalWorkspaceTasksSession,
  useTaskListClock,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import { WaitingMentionCard } from "./waiting-mention-card.tsx";
import { useAccountWorkspaceInbox } from "./workspace-inbox-items.tsx";
import { useWorkspacesApi } from "./workspaces-api.ts";
import { taskLink, documentLink } from "./workspaces-links.ts";

/** Cards that the person closed with `Later`. They are back when Sigo starts again, or somebody writes again. */
const laterStore = createStore<{ readonly closed: ReadonlySet<string> }>(() => ({
  closed: new Set(),
}));

const keyOf = ({ workspace, commentId }: WorkspaceInboxMention) => `${workspace.id}/${commentId}`;

/**
 * Who waits for the person, on the page of Workspaces (decision 0215). One card at a time, the longest wait
 * first. The red dot on the icon stays until the mention was read, whatever happens to the card.
 */
export function WorkspaceWaitingMentions({
  floats,
}: {
  /** Over a list, as the board draws it. Beside anything that is read or written it takes its own room. */
  readonly floats: boolean;
}) {
  const open = useOptionalWorkspaceTasksSession();
  const { mentions } = useAccountWorkspaceInbox();
  return open ? (
    <OfOpenWorkspace key={open.workspace.id} open={open} inbox={mentions ?? []} floats={floats} />
  ) : (
    <OneCard waiting={mentions ?? []} openId={undefined} floats={floats} />
  );
}

function OfOpenWorkspace({
  open,
  inbox,
  floats,
}: {
  readonly open: WorkspaceTasksContextValue;
  readonly inbox: readonly WorkspaceInboxMention[];
  readonly floats: boolean;
}) {
  const { waiting: here, isCurrent } = useOpenWorkspaceMentions(open);
  const { id } = open.workspace;
  useInboxFollowsReplica(id, isCurrent ? here : undefined);
  const known = new Set(here.map(keyOf));
  // A replica that has not caught up takes nothing away from what the Inbox knows.
  const others = inbox.filter((mention) =>
    mention.workspace.id === id ? !isCurrent && !known.has(keyOf(mention)) : true,
  );
  const waiting = [...here, ...others].sort((a, b) => a.since - b.since);
  return <OneCard waiting={waiting} openId={id} floats={floats} />;
}

/**
 * The replica knows of the open Workspace before the Service has summed it up. The cached Inbox says the
 * same, so the red dot goes with the reading and stays gone when the person leaves the page.
 */
function useInboxFollowsReplica(
  workspaceId: string,
  here: readonly WorkspaceInboxMention[] | undefined,
): void {
  const origin = useWorkspacesApi()?.origin;
  const queryClient = useQueryClient();
  const { mentions } = useAccountWorkspaceInbox();
  const longest = here?.[0];
  const known = here !== undefined;
  const cached = mentions?.find(({ workspace }) => workspace.id === workspaceId);
  const differs = known && (longest && keyOf(longest)) !== (cached && keyOf(cached));
  useEffect(() => {
    if (!origin || !differs) return;
    queryClient.setQueryData<WorkspaceInboxOutput>(
      workspacesQueryKeys.inbox(origin),
      (inbox = EMPTY_WORKSPACE_INBOX) => ({
        ...inbox,
        waitingMentions: [
          ...(inbox.waitingMentions ?? []).filter(({ workspace }) => workspace.id !== workspaceId),
          ...(longest ? [longest] : []),
        ],
      }),
    );
  }, [origin, queryClient, workspaceId, differs, longest]);
}

function OneCard({
  waiting,
  openId,
  floats,
}: {
  readonly waiting: readonly WorkspaceInboxMention[];
  readonly openId: string | undefined;
  readonly floats: boolean;
}) {
  const navigate = useNavigate();
  const now = useTaskListClock();
  const closed = useStore(laterStore, (state) => state.closed);
  const [opening, setOpening] = useState<string>();
  if (opening && !waiting.some((mention) => keyOf(mention) === opening)) setOpening(undefined);
  const next = waiting.find((mention) => keyOf(mention) !== opening && !closed.has(keyOf(mention)));
  const nextKey = next && keyOf(next);
  const typing = useTyping();
  const [shownKey, setShownKey] = useState<string>();
  // Nothing moves under somebody who writes.
  if (!typing && nextKey !== shownKey) setShownKey(nextKey);
  const shown = nextKey !== undefined && nextKey === shownKey;
  const { cardRef, focusNext } = useCardFocus(shown ? shownKey : undefined);

  if (!next || !shown) return null;
  return (
    <div
      data-slot="waiting-mentions"
      className={cn(
        "pointer-events-none flex flex-none justify-center px-8",
        floats ? "absolute inset-x-0 bottom-6 z-1" : "pt-2 pb-4",
      )}
      data-floats={floats ? "" : undefined}
    >
      <WaitingMentionCard
        key={nextKey}
        ref={cardRef}
        mention={next}
        elsewhere={next.workspace.id !== openId}
        now={now}
        onOpen={() => {
          setOpening(nextKey);
          void navigate(
            next.subject.kind === "task"
              ? taskLink(next.workspace.id, next.subject.key)
              : documentLink(next.workspace.id, next.subject.id, next.commentId),
          ).catch(() => setOpening(undefined));
        }}
        onLater={() => {
          focusNext();
          laterStore.setState({ closed: new Set([...closed, keyOf(next)]) });
        }}
      />
    </div>
  );
}

/** Whether the person writes somewhere on the page. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(() => isEditableShortcutTarget(document.activeElement));
  useEffect(() => {
    const onIn = (event: FocusEvent) => setTyping(isEditableShortcutTarget(event.target));
    const onOut = (event: FocusEvent) => setTyping(isEditableShortcutTarget(event.relatedTarget));
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  return typing;
}

/**
 * The card has the focus when its page comes on the screen (rule A16), and after `Later` the next one has it.
 * One that comes while the person does something here moves no focus, and nobody loses the caret to it.
 */
function useCardFocus(shownKey: string | undefined) {
  const cardRef = useRef<HTMLElement>(null);
  const takesFocusRef = useRef(true);
  const onScreen = usePageOnScreen();
  useEffect(() => {
    if (!onScreen) takesFocusRef.current = true;
    if (!onScreen || shownKey === undefined || !takesFocusRef.current) return;
    takesFocusRef.current = false;
    if (isEditableShortcutTarget(document.activeElement)) return;
    cardRef.current?.focus({ preventScroll: true });
  }, [onScreen, shownKey]);
  useEffect(() => {
    const onUse = () => {
      takesFocusRef.current = false;
    };
    document.addEventListener("pointerdown", onUse, true);
    document.addEventListener("keydown", onUse, true);
    return () => {
      document.removeEventListener("pointerdown", onUse, true);
      document.removeEventListener("keydown", onUse, true);
    };
  }, []);
  return {
    cardRef,
    focusNext: () => {
      takesFocusRef.current = true;
    },
  };
}
