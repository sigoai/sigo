import type { TaskDiscussionThread } from "@sigo/tasks/client";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { parseCommentAddress } from "./comment-address.ts";
import { findComment, focusComment, holdInView } from "./comment-place.ts";
import type { PointedComment } from "./task-comment-thread.tsx";

/** As long as the light of a comment in comments.css. */
const LIT_MS = 2_000;

interface Target {
  readonly id: string;
  readonly threadId: string | undefined;
  readonly whole: boolean;
  /** Another comment stands in for the one that is gone, so it is not lit. */
  readonly isStandIn: boolean;
}

/** Leads to one comment of a Task: the one that a link names, or one that `point` is called with. */
export function usePointedComment({
  root,
  linked,
  threads,
  known,
  isSynced,
  isOffline,
  notify,
}: {
  readonly root: RefObject<HTMLElement | null>;
  /** The address of a comment, from a link. */
  readonly linked: string | undefined;
  readonly threads: readonly TaskDiscussionThread[];
  readonly known: boolean;
  readonly isSynced: boolean;
  readonly isOffline: boolean;
  readonly notify: (message: string) => void;
}): { readonly pointed: PointedComment | undefined; readonly point: (id: string) => void } {
  const [target, setTarget] = useState<Target>();
  const [isLeading, setIsLeading] = useState(false);
  const [followed, setFollowed] = useState<{ readonly link: string; readonly isGone: boolean }>();
  const said = useRef("");

  const threadIdOf = (id: string) =>
    threads.find(({ comments }) => comments.some((comment) => comment.id === id))?.id;

  function lead(id: string, whole: boolean, isStandIn = false) {
    setTarget({ id, threadId: threadIdOf(id), whole, isStandIn });
    setIsLeading(true);
  }

  // During render, so that the first frame with the comment already shows it.
  if (followed?.link !== linked) {
    const { id, threadId } = parseCommentAddress(linked ?? "");
    if (linked === undefined) setFollowed(undefined);
    else if (threadIdOf(id) !== undefined) {
      setFollowed({ link: linked, isGone: false });
      lead(id, true);
    } else if (known && isSynced) {
      setFollowed({ link: linked, isGone: true });
      // What was said around it is still there. A thread has the id of its first comment.
      if (threadId !== undefined && threadIdOf(threadId) !== undefined) lead(threadId, false, true);
    }
  }

  // A comment that is deleted while the page leads to it leaves another element in its place.
  const isDeleted = threads.some(({ comments }) =>
    comments.some(({ id, body }) => id === target?.id && body === null),
  );
  useLayoutEffect(() => {
    if (!isLeading || !target || !root.current) return;
    const element = findComment(root.current, target.id, target.threadId);
    if (!element) return;
    const release = holdInView(element, LIT_MS);
    focusComment(element);
    const timer = setTimeout(() => setIsLeading(false), LIT_MS);
    return () => {
      clearTimeout(timer);
      release();
    };
  }, [root, target, isLeading, isDeleted]);

  const isAwaited = linked !== undefined && followed?.link !== linked && known;
  let problem: string | undefined;
  if (followed?.isGone) problem = "This comment was deleted";
  else if (isAwaited && isOffline) problem = "This comment loads when you are online";
  const report = useEffectEvent((message: string) => {
    const saying = `${linked ?? ""}\n${message}`;
    // A connection that drops and returns says nothing new.
    if (said.current === saying) return;
    said.current = saying;
    notify(message);
  });
  useEffect(() => {
    if (problem) report(problem);
  }, [problem]);

  return {
    pointed: target && {
      id: target.id,
      whole: target.whole,
      lit: isLeading && !target.isStandIn,
    },
    point: (id) => lead(id, false),
  };
}
