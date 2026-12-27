import type { TaskDiscussionThread } from "@sigo/tasks/client";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { findComment, focusComment, holdInView } from "./comment-place.ts";
import type { PointedComment } from "./task-comment-thread.tsx";

/** As long as the light of a comment in comments.css. */
const LIT_MS = 2_000;

interface Target {
  readonly id: string;
  readonly threadId: string | undefined;
  readonly whole: boolean;
}

/** Leads to one comment of a Task: the one that a link names, or one that `point` is called with. */
export function usePointedComment({
  root,
  linkedId,
  threads,
  known,
  isSynced,
  isOffline,
  notify,
}: {
  readonly root: RefObject<HTMLElement | null>;
  readonly linkedId: string | undefined;
  readonly threads: readonly TaskDiscussionThread[];
  readonly known: boolean;
  readonly isSynced: boolean;
  readonly isOffline: boolean;
  readonly notify: (message: string) => void;
}): { readonly pointed: PointedComment | undefined; readonly point: (id: string) => void } {
  const [target, setTarget] = useState<Target>();
  const [lit, setLit] = useState(false);
  const [followed, setFollowed] = useState<string>();
  const said = useRef("");

  const threadIdOf = (id: string) =>
    threads.find(({ comments }) => comments.some((comment) => comment.id === id))?.id;

  function lead(id: string, whole: boolean) {
    setTarget({ id, threadId: threadIdOf(id), whole });
    setLit(true);
  }

  // During render, so that the first frame with the comment already shows it.
  if (followed !== linkedId) {
    if (linkedId === undefined) setFollowed(undefined);
    else if (threadIdOf(linkedId) !== undefined) {
      setFollowed(linkedId);
      lead(linkedId, true);
    }
  }

  useLayoutEffect(() => {
    const element = target && root.current && findComment(root.current, target.id, target.threadId);
    if (!element) return;
    const release = holdInView(element, LIT_MS);
    focusComment(element);
    const timer = setTimeout(() => setLit(false), LIT_MS);
    return () => {
      clearTimeout(timer);
      release();
    };
  }, [root, target]);

  const missing = linkedId !== undefined && followed !== linkedId && known;
  const problem = !missing
    ? undefined
    : isSynced
      ? "This comment was deleted"
      : isOffline
        ? "This comment loads when you are online"
        : undefined;
  const report = useEffectEvent((message: string) => {
    const saying = `${linkedId ?? ""}\n${message}`;
    // A connection that drops and returns says nothing new.
    if (said.current === saying) return;
    said.current = saying;
    notify(message);
  });
  useEffect(() => {
    if (problem) report(problem);
  }, [problem]);

  return {
    pointed: target && { id: target.id, whole: target.whole, lit },
    point: (id) => lead(id, false),
  };
}
