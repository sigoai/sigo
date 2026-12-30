import {
  markUpdatesReadOptimistically,
  subjectUpdatesCollectionDescriptor,
} from "@sigo/comments/client";
import { subjectKey } from "@sigo/comments/contract";
import { MOTION_DURATION } from "@sigo/design-tokens";
import { useStore } from "@sigo/state/react";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { createContext, use, useEffect, useLayoutEffect, useRef, useState } from "react";

import { usePageOnScreen } from "../desktop-host/page-on-screen.ts";
import { parseCommentAddress } from "../tasks/comment-address.ts";
import { findComment, focusComment } from "../tasks/comment-place.ts";
import { useWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";
import type { DocumentComments } from "./document-comments.ts";

export const DocumentCommentLinkContext = createContext<string | undefined>(undefined);

/** A link can arrive before the partition, or while the rail is closed on this device. */
function useOpenLinkedComment(comments: DocumentComments, linked: string | undefined) {
  const { syncStatus, showInfoToast } = useWorkspaceTasksSession();
  const opened = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!linked) {
      opened.current = undefined;
      comments.point(undefined);
      return;
    }
    if (opened.current === linked) return;
    const { id, threadId } = parseCommentAddress(linked);
    const match = comments.threads.find((row) => row.comments.some((item) => item.id === id));
    if (!match && (!comments.known || syncStatus !== "synced")) return;
    opened.current = linked;
    const thread = match ?? comments.threads.find((row) => row.id === threadId);
    if (!thread) {
      showInfoToast("This comment was deleted");
      return;
    }
    comments.point(match ? id : undefined);
    comments.setResolved(Boolean(thread.resolution));
    comments.select(thread.id);
    if (!comments.open) comments.toggle(true);
  }, [comments, linked, showInfoToast, syncStatus]);
}

/** The card can be offscreen, collapsed, or behind a different tab. Only seeing it settles a mention. */
export function useDocumentCommentNavigation(
  rail: HTMLElement | null,
  comments: DocumentComments,
  sync: WorkspaceSyncSession,
  cards: readonly string[],
) {
  const { linked, point } = comments;
  const onScreen = usePageOnScreen();
  const { documentId, selected } = comments;
  const updates = sync.getCollection(subjectUpdatesCollectionDescriptor);
  const key = subjectKey({ kind: "document", id: documentId });
  const update = useStore(updates, () => updates.get(key));
  const readThrough = useRef(0);
  const lit = onScreen && rail ? linked : undefined;
  const followed = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!linked) followed.current = undefined;
    if (!linked || !onScreen || !rail || followed.current === linked) return;
    const element = findComment(rail, linked);
    if (!element || element.closest("[data-card]")?.getAttribute("data-card") !== selected) return;
    element.scrollIntoView({ block: "center" });
    focusComment(element);
    followed.current = linked;
  }, [linked, onScreen, rail, selected, cards]);
  useEffect(() => {
    if (!lit) return;
    const timer = setTimeout(() => point(undefined), MOTION_DURATION.pulse.value);
    return () => clearTimeout(timer);
  }, [lit, point]);
  useEffect(() => {
    if (
      !onScreen ||
      !rail ||
      !update ||
      update.mentionedAt === null ||
      update.news.kind !== "comment"
    )
      return;
    const target = findComment(rail, update.news.commentId);
    if (!target) return;
    const observer = new IntersectionObserver((entries) => {
      if (
        !entries.some((row) => row.isIntersecting && row.intersectionRect.height > 0) ||
        readThrough.current >= update.through
      )
        return;
      readThrough.current = update.through;
      void markUpdatesReadOptimistically(sync, [update]).confirmed.catch(() => undefined);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [sync, update, onScreen, rail, cards]);
  return lit;
}

/** Ordinary updates are read on the page, even when the reader closed the rail.
 * Mentions still wait for the actual comment to come into view. */
export function useDocumentReading(
  comments: DocumentComments,
  sync: WorkspaceSyncSession,
  enabled: boolean,
) {
  const { documentId } = comments;
  const onScreen = usePageOnScreen();
  const updates = sync.getCollection(subjectUpdatesCollectionDescriptor);
  const key = subjectKey({ kind: "document", id: documentId });
  const update = useStore(updates, () => updates.get(key));
  const explicit = use(DocumentCommentLinkContext);
  const { syncStatus, isOffline } = useWorkspaceTasksSession();
  // Freeze the opening target before the optimistic read removes the update.
  // Later arrivals must not move a reader who is already working in the page.
  const [first, setFirst] = useState<string | null>();
  if (
    enabled &&
    onScreen &&
    first === undefined &&
    (update || syncStatus === "synced" || isOffline)
  )
    setFirst(explicit ? null : (update?.firstCommentId ?? null));
  useOpenLinkedComment(comments, explicit ?? first ?? undefined);
  const through = useRef(0);
  useEffect(() => {
    if (
      !enabled ||
      !onScreen ||
      !update ||
      update.mentionedAt !== null ||
      update.through <= through.current
    )
      return;
    through.current = update.through;
    void markUpdatesReadOptimistically(sync, [update]).confirmed.catch(() => undefined);
  }, [enabled, onScreen, update, sync]);
}

export function useUnreadDocuments(sync: WorkspaceSyncSession) {
  const updates = useStore(
    sync.getCollection(subjectUpdatesCollectionDescriptor),
    (state) => state,
  );
  return new Set(
    updates.flatMap(({ subject }) => (subject.kind === "document" ? [subject.id] : [])),
  );
}
