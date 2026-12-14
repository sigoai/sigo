import type { ChatEntry } from "@sigo/conversations/headless";
import { ArrowDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { ChatEntryView } from "./chat-thread-entry.tsx";
import type { EntryRenderers } from "./chat-thread-types.ts";
import { Spinner } from "./spinner.tsx";

/** How far from the bottom still counts as reading the latest entries. */
const FOLLOW_SLACK = 16;
/** How close to the top earlier messages are asked for, so they are usually in before the user gets there. */
const OLDER_SLACK = 320;

/**
 * Messages pinned to the bottom (decision 0091): new entries follow automatically at the bottom; scrolled up, the
 * list stays put and a capsule counts what arrived below.
 */
export function ChatMessageList({
  entries,
  sends = 0,
  loadingOlder = false,
  onLoadOlder,
  live,
  ...renderers
}: {
  entries: readonly ChatEntry[];
  sends?: number;
  loadingOlder?: boolean | undefined;
  onLoadOlder?: (() => void) | undefined;
  /** The live row, the stream's last row while the agent works. */
  live?: React.ReactNode;
} & EntryRenderers) {
  const listRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [followedSends, setFollowedSends] = useState(sends);
  if (sends !== followedSends) {
    setFollowedSends(sends);
    setFollowing(true);
  }
  // The last entry the user had seen when they scrolled up; counting from it ignores pages loaded above.
  const [seenId, setSeenId] = useState<string | undefined>();
  const [pointerInside, setPointerInside] = useState(false);
  const lastId = entries.at(-1)?.id;
  const unseen = following
    ? 0
    : entries.length - 1 - entries.findIndex((entry) => entry.id === seenId);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (following && list) list.scrollTop = list.scrollHeight;
  }, [following, lastId]);

  // Content that appears above (an earlier page, the loading row) moves the list down by its height, so what the
  // user was reading stays where it was. The browser's own scroll anchoring is off: not every engine has it.
  const firstId = entries[0]?.id;
  const above = useRef<{ firstId: string | undefined; loadingOlder: boolean; height: number }>(
    undefined,
  );
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const before = above.current;
    if (before && (before.firstId !== firstId || before.loadingOlder !== loadingOlder))
      list.scrollTop += list.scrollHeight - before.height;
    above.current = { firstId, loadingOlder, height: list.scrollHeight };
  });

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    if (list.scrollTop <= OLDER_SLACK) onLoadOlder?.();
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_SLACK;
    if (atBottom === following) return;
    setFollowing(atBottom);
    if (!atBottom) setSeenId(lastId);
  }

  function jumpToLatest() {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    setFollowing(true);
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        role="region"
        aria-label="Conversation"
        data-slot="chat-thread-list"
        // The scrollbar shows while the pointer is over the list or it is scrolled back, as the terminal's does
        // (styles.css `.thin-scroll`). Attributes, not `:hover`: Chromium repaints a styled scrollbar only on them.
        data-pointer-inside={pointerInside ? "" : undefined}
        data-scrolled-back={following ? undefined : ""}
        // The list scrolls even when nothing in it can take focus, so keyboard users reach it directly.
        tabIndex={0}
        onScroll={onScroll}
        onPointerEnter={() => setPointerInside(true)}
        onPointerLeave={() => setPointerInside(false)}
        className="chat-scroll thin-scroll flex min-h-0 flex-1 flex-col overflow-auto [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none focus-visible:ring-inset"
      >
        {/* mt-auto pins messages to the bottom while still allowing scrolling to the top when content overflows.
            The list scrolls edge to edge; its content is one centred column, at most 720 with gutters (decision 0096). */}
        <div className="mx-auto mt-auto box-border flex w-full max-w-180 flex-col gap-3.5 px-5 pt-4 pb-3.5 text-body-lg leading-5.5">
          {loadingOlder && (
            <div
              role="status"
              className="flex h-6 shrink-0 items-center justify-center gap-1.5 text-caption text-fg-subtle"
            >
              <Spinner className="size-3" />
              Loading earlier messages
            </div>
          )}
          {entries.map((entry) => (
            <ChatEntryView key={entry.id} entry={entry} {...renderers} />
          ))}
          {live}
        </div>
      </div>
      {unseen > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-2.5 left-1/2 flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-surface-popover pr-3 pl-2.5 text-label font-medium whitespace-nowrap text-fg shadow-overlay ring-[0.5px] ring-line-hair focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <ArrowDown aria-hidden="true" className="size-3" strokeWidth={1.8} />
          {unseen === 1 ? "1 new message" : `${unseen} new messages`}
        </button>
      )}
    </div>
  );
}
