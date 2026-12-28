import { MOTION_DURATION } from "@sigo/design-tokens";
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

/** The light of a comment in comments.css lasts as long. */
const LIT_MS = MOTION_DURATION.pulse.value;

interface Target {
  readonly id: string;
  readonly threadId: string | undefined;
  readonly whole: boolean;
  /** Nobody asked for exactly this comment, so it is not lit. */
  readonly isQuiet: boolean;
}

/**
 * Leads to one comment of a Task: the one that a link names, the first new one, or one that `point` is
 * called with.
 */
export function usePointedComment({
  root,
  linked,
  firstNewId,
  mayLeadToNew,
  threads,
  known,
  isSynced,
  isOffline,
  notify,
}: {
  readonly root: RefObject<HTMLElement | null>;
  /** The address of a comment, from a link. */
  readonly linked: string | undefined;
  /** The first comment that is new to the person. A link goes before it. */
  readonly firstNewId: string | undefined;
  /** Nobody reads or writes on the page yet, so it may still move there. */
  readonly mayLeadToNew: boolean;
  readonly threads: readonly TaskDiscussionThread[];
  readonly known: boolean;
  readonly isSynced: boolean;
  readonly isOffline: boolean;
  readonly notify: (message: string) => void;
}): { readonly pointed: PointedComment | undefined; readonly point: (id: string) => void } {
  const [target, setTarget] = useState<Target>();
  const [isLeading, setIsLeading] = useState(false);
  const [followed, setFollowed] = useState<{ readonly link: string; readonly isGone: boolean }>();
  const [isStarted, setIsStarted] = useState(false);
  const said = useRef("");

  const threadIdOf = (id: string) =>
    threads.find(({ comments }) => comments.some((comment) => comment.id === id))?.id;

  function lead(id: string, whole: boolean, isQuiet = false) {
    setTarget({ id, threadId: threadIdOf(id), whole, isQuiet });
    setIsLeading(true);
  }

  // During render, so that the first frame with the comment already shows it.
  if (!isStarted && (linked !== undefined || (firstNewId !== undefined && known))) {
    setIsStarted(true);
    if (linked === undefined && firstNewId !== undefined && mayLeadToNew && threadIdOf(firstNewId))
      lead(firstNewId, false, true);
  }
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
      lit: isLeading && !target.isQuiet,
    },
    point: (id) => lead(id, false),
  };
}
