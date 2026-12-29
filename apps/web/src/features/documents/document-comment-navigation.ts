import {
  markUpdatesReadOptimistically,
  subjectUpdatesCollectionDescriptor,
} from "@sigo/comments/client";
import { subjectKey } from "@sigo/comments/contract";
import { MOTION_DURATION } from "@sigo/design-tokens";
import { useStore } from "@sigo/state/react";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import {
  createContext,
  use,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";

import { usePageOnScreen } from "../desktop-host/page-on-screen.ts";
import { findComment, focusComment } from "../tasks/comment-place.ts";
import type { DocumentComments } from "./document-comments.ts";

export const DocumentCommentLinkContext = createContext<string | undefined>(undefined);

/** A link can arrive before the partition, or while the rail is closed on this device. */
export function useOpenLinkedComment(comments: DocumentComments) {
  const linked = use(DocumentCommentLinkContext);
  const opened = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!linked) {
      opened.current = undefined;
      return;
    }
    if (opened.current === linked) return;
    const thread = comments.threads.find((row) => row.comments.some((item) => item.id === linked));
    if (!thread) return;
    opened.current = linked;
    comments.setResolved(Boolean(thread.resolution));
    comments.select(thread.id);
    if (!comments.open) comments.toggle(true);
  }, [comments, linked]);
}

/** The card can be offscreen, collapsed, or behind a different tab. Only seeing it settles a mention. */
export function useDocumentCommentNavigation(
  rail: RefObject<HTMLElement | null>,
  comments: DocumentComments,
  sync: WorkspaceSyncSession,
) {
  const linked = use(DocumentCommentLinkContext);
  const onScreen = usePageOnScreen();
  const { documentId, cards, selected } = comments;
  const updates = sync.getCollection(subjectUpdatesCollectionDescriptor);
  const key = subjectKey({ kind: "document", id: documentId });
  const update = useStore(updates, () => updates.get(key));
  const readThrough = useRef(0);
  const [faded, setFaded] = useState<string>();
  const lit =
    onScreen &&
    linked !== faded &&
    cards.some((card) => card.id === selected && card.thread?.comments.some((c) => c.id === linked))
      ? linked
      : undefined;
  const followed = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!linked) followed.current = undefined;
    if (!linked || !onScreen || !rail.current || followed.current === linked) return;
    const element = findComment(rail.current, linked);
    if (!element || element.closest("[data-card]")?.getAttribute("data-card") !== selected) return;
    followed.current = linked;
    element.scrollIntoView({ block: "center" });
    focusComment(element);
  }, [linked, onScreen, rail, selected, cards]);
  useEffect(() => {
    if (!lit) return;
    const timer = setTimeout(() => setFaded(lit), MOTION_DURATION.pulse.value);
    return () => clearTimeout(timer);
  }, [lit]);
  useEffect(() => {
    if (
      !onScreen ||
      !rail.current ||
      !update ||
      update.mentionedAt === null ||
      update.news.kind !== "comment"
    )
      return;
    const target = findComment(rail.current, update.news.commentId);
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
  documentId: string,
  sync: WorkspaceSyncSession,
  enabled: boolean,
) {
  const onScreen = usePageOnScreen();
  const updates = sync.getCollection(subjectUpdatesCollectionDescriptor);
  const key = subjectKey({ kind: "document", id: documentId });
  const update = useStore(updates, () => updates.get(key));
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
