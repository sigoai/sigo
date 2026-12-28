import type { TaskDiscussionThread } from "@sigo/tasks/client";
import { useEffect, useEffectEvent, useLayoutEffect, useState, type RefObject } from "react";

import { commentPosition, scrollerOf } from "./comment-place.ts";

export interface NewComments {
  readonly count: number;
  readonly firstId: string;
  readonly isAbove: boolean;
}

/**
 * Comments of others that arrived since the page was opened and have not been on the screen. An agent
 * that wrote for the reader counts as another: that is news too (ADR-0112).
 */
export function useNewComments({
  root,
  threads,
  known,
  onScreen,
  accountId,
}: {
  readonly root: RefObject<HTMLElement | null>;
  readonly threads: readonly TaskDiscussionThread[];
  readonly known: boolean;
  /** Somebody can see the page. Behind another tab nothing counts as seen. */
  readonly onScreen: boolean;
  readonly accountId: string | null;
}): NewComments | undefined {
  const [seen, setSeen] = useState<ReadonlySet<string>>();
  const [isAbove, setIsAbove] = useState(false);
  const comments = threads.flatMap((thread) => thread.comments);
  if (known && onScreen && seen === undefined) setSeen(new Set(comments.map(({ id }) => id)));

  const newIds = comments.flatMap(({ id, body, authorId, via }) =>
    seen === undefined || seen.has(id) || body === null || (authorId === accountId && via === null)
      ? []
      : [id],
  );
  const arrived = newIds.join(" ");

  const look = useEffectEvent(() => {
    const page = root.current;
    if (!page || !onScreen || seen === undefined) return;
    const positions = newIds.map((id) => commentPosition(page, id));
    const seenNow = newIds.filter((_, index) => positions[index] === "seen");
    if (seenNow.length > 0) setSeen(new Set([...seen, ...seenNow]));
    setIsAbove(positions.find((position) => position !== "seen") === "above");
  });

  // Before the paint: what arrives in front of the reader is never announced.
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect, react-hooks-js/set-state-in-effect -- Only the layout after the commit tells what is on the screen.
    if (arrived && onScreen) look();
  }, [arrived, onScreen]);

  useEffect(() => {
    const scroller = root.current && scrollerOf(root.current);
    if (!arrived || !scroller) return;
    const observer = new ResizeObserver(() => look());
    const onScroll = () => look();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [arrived, root]);

  const firstId = newIds[0];
  return firstId === undefined ? undefined : { count: newIds.length, firstId, isAbove };
}
