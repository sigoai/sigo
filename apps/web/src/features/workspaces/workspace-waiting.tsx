import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  readWorkspaceInboxWaiting,
  workspaceInboxWaitingFields,
  type WorkspaceInboxWaitingItem,
  type WorkspaceInboxOutput,
} from "@sigo/workspaces/contract";
import { EMPTY_WORKSPACE_INBOX, workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { Button, cn } from "../../ui/index.ts";
import { usePageOnScreen } from "../desktop-host/page-on-screen.ts";
import {
  isEditableShortcutTarget,
  useOpenWorkspaceWaiting,
  useOptionalWorkspaceTasksSession,
  useTaskListClock,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import { WaitingCard } from "./waiting-card.tsx";
import {
  useAccountWorkspaceInbox,
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouRows,
} from "./workspace-inbox-items.tsx";
import { useWorkspacesApi } from "./workspaces-api.ts";
import { taskLink, documentLink } from "./workspaces-links.ts";

/** Cards that the person closed with `Later`. They are back when Sigo starts again, or somebody writes again. */
const laterStore = createStore<{ readonly closed: ReadonlySet<string> }>(() => ({
  closed: new Set(),
}));

const keyOf = ({ workspace, subject, commentId, since }: WorkspaceInboxWaitingItem) =>
  JSON.stringify([workspace.id, subject.kind, subject.id, commentId, since]);

/**
 * Who waits for the person, on the page of Workspaces (decision 0215). One card at a time, the longest wait
 * first. The red dot on the icon stays until the waiting item is settled, whatever happens to the card.
 */
export function WorkspaceWaiting({
  floats,
  openTaskKey,
}: {
  /** The Task whose page is open. A page with a result leads to the next one itself. */
  readonly openTaskKey?: string | undefined;
  /** Over a list, as the board draws it. Beside anything that is read or written it takes its own room. */
  readonly floats: boolean;
}) {
  const open = useOptionalWorkspaceTasksSession();
  const { waiting } = useAccountWorkspaceInbox();
  return open ? (
    <OfOpenWorkspace
      key={open.workspace.id}
      open={open}
      inbox={waiting ?? []}
      floats={floats}
      openTaskKey={openTaskKey}
    />
  ) : (
    <OneCard waiting={waiting ?? []} openId={undefined} floats={floats} />
  );
}

function OfOpenWorkspace({
  open,
  inbox,
  floats,
  openTaskKey,
}: {
  readonly open: WorkspaceTasksContextValue;
  readonly inbox: readonly WorkspaceInboxWaitingItem[];
  readonly floats: boolean;
  readonly openTaskKey: string | undefined;
}) {
  const { waiting: here, isCurrent } = useOpenWorkspaceWaiting(open);
  const { id } = open.workspace;
  useInboxFollowsReplica(id, isCurrent ? here : undefined);
  const known = new Set(here.map(keyOf));
  // A replica that has not caught up takes nothing away from what the Inbox knows.
  const others = inbox.filter((item) =>
    item.workspace.id === id ? !isCurrent && !known.has(keyOf(item)) : true,
  );
  const tasks = open.session.getCollection(tasksCollectionDescriptor);
  // Its page asks for the review and then names the next one, so a card beside it would ask twice (decision 0273).
  const pageHasResult = useStore(
    tasks,
    () =>
      openTaskKey !== undefined &&
      tasks
        .list()
        .some(
          (task) =>
            task.delivery !== undefined &&
            (task.identifier === openTaskKey || task.id === openTaskKey),
        ),
  );
  const isAskedByPage = ({ workspace, reason }: WorkspaceInboxWaitingItem) =>
    pageHasResult && workspace.id === id && reason === "review";
  const waiting = [...here, ...others]
    .filter((item) => !isAskedByPage(item))
    .sort((a, b) => a.since - b.since);
  return <OneCard waiting={waiting} openId={id} floats={floats} />;
}

/**
 * The replica knows of the open Workspace before the Service has summed it up. The cached Inbox says the
 * same, so the red dot goes with the reading and stays gone when the person leaves the page.
 */
function useInboxFollowsReplica(
  workspaceId: string,
  here: readonly WorkspaceInboxWaitingItem[] | undefined,
): void {
  const origin = useWorkspacesApi()?.origin;
  const queryClient = useQueryClient();
  const { waiting } = useAccountWorkspaceInbox();
  const cached = waiting?.filter(({ workspace }) => workspace.id === workspaceId);
  const differs =
    here !== undefined && JSON.stringify(here.slice(0, 50)) !== JSON.stringify(cached);
  useEffect(() => {
    if (!origin || !differs || !here) return;
    queryClient.setQueryData<WorkspaceInboxOutput>(
      workspacesQueryKeys.inbox(origin),
      (inbox = EMPTY_WORKSPACE_INBOX) => {
        const workspace = here[0]?.workspace;
        const groups = readWorkspaceInboxWaiting(inbox);
        return {
          ...inbox,
          ...workspaceInboxWaitingFields([
            ...groups.filter(({ workspace }) => workspace.id !== workspaceId),
            ...(workspace ? [{ workspace, total: here.length, items: here.slice(0, 50) }] : []),
          ]),
        };
      },
    );
  }, [origin, queryClient, workspaceId, differs, here]);
}

function OneCard({
  waiting,
  openId,
  floats,
}: {
  readonly waiting: readonly WorkspaceInboxWaitingItem[];
  readonly openId: string | undefined;
  readonly floats: boolean;
}) {
  const navigate = useNavigate();
  const now = useTaskListClock();
  const closed = useStore(laterStore, (state) => state.closed);
  const [opening, setOpening] = useState<string>();
  if (opening && !waiting.some((item) => keyOf(item) === opening)) setOpening(undefined);
  const { api, items, notifications } = useAccountWorkspaceInbox();
  const next = waiting.find((item) => keyOf(item) !== opening && !closed.has(keyOf(item)));
  // The account sends the newest request first. The oldest wait across both sources takes the card.
  const request = items.toReversed().find(({ id }) => !closed.has(id));
  const pending = request && (!next || request.createdAt <= next.since) ? request : undefined;
  const outcome = !pending && !next ? notifications[0] : undefined;
  const nextKey = pending?.id ?? (next ? keyOf(next) : outcome?.id);
  const typing = useTyping();
  const [shownKey, setShownKey] = useState<string>();
  // Nothing moves under somebody who writes.
  if (!typing && nextKey !== shownKey) setShownKey(nextKey);
  const shown = nextKey !== undefined && nextKey === shownKey;
  const { cardRef, focusNext } = useCardFocus(shown ? shownKey : undefined);

  if (!shown || !nextKey) return null;
  function later() {
    if (!nextKey) return;
    focusNext();
    laterStore.setState({ closed: new Set([...closed, nextKey]) });
  }
  return (
    <div
      data-slot="waiting-mentions"
      className={cn(
        "pointer-events-none flex flex-none justify-center px-8",
        floats ? "absolute inset-x-0 bottom-6 z-1" : "pt-2 pb-4",
      )}
      data-floats={floats ? "" : undefined}
    >
      {api && (pending || outcome) ? (
        <section
          key={nextKey}
          ref={cardRef}
          tabIndex={-1}
          aria-label="Workspace updates"
          className="pointer-events-auto box-border w-full max-w-178 rounded-panel bg-surface-popover px-4 py-3.5 text-body text-fg shadow-composer outline-none focus-visible:shadow-composer-focus"
        >
          {pending && (
            <>
              <WorkspaceInboxNeedsYouRows api={api} items={[pending]} now={now} />
              <Button
                type="button"
                variant="ghost"
                onClick={later}
                className="ms-auto flex text-fg-muted"
              >
                Later
              </Button>
            </>
          )}
          {outcome && <WorkspaceInboxDoneRows api={api} notifications={[outcome]} now={now} />}
        </section>
      ) : (
        next && (
          <WaitingCard
            key={nextKey}
            ref={cardRef}
            item={next}
            elsewhere={next.workspace.id !== openId}
            now={now}
            onOpen={() => {
              setOpening(nextKey);
              void navigate(
                next.subject.kind === "task"
                  ? taskLink(next.workspace.id, next.subject.key)
                  : documentLink(next.workspace.id, next.subject.id, next.commentId ?? undefined),
              ).catch(() => setOpening(undefined));
            }}
            onLater={later}
          />
        )
      )}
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
