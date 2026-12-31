import { dayLabel } from "@sigo/conversations/client";
import type { ChatRow } from "@sigo/daemon-protocol";
import { ArrowDown } from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { ChatRowView, type ChatRowActions } from "./chat-rows.tsx";
import { useNow } from "./lib/clock.tsx";

/** How far from the bottom still counts as reading the latest entries. */
const FOLLOW_SLACK = 16;
/** How close to the top earlier messages are asked for, so they are usually in before the user gets there. */
const OLDER_SLACK = 320;

function isAtLatest(list: HTMLElement): boolean {
  return list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_SLACK;
}

const sameDay = (one: number, other: number) =>
  new Date(one).toDateString() === new Date(other).toDateString();

/**
 * The conversation, pinned to its end (decision 0091): new rows follow by themselves there; scrolled up, the list stays
 * put and a capsule counts what arrived below.
 */
export function ChatStream({
  rows,
  ownSend,
  onLoadOlder,
  onUndo,
  children,
  ...actions
}: {
  readonly rows: readonly ChatRow[];
  /** The message this device sent last: sending one brings the list back to its end. */
  readonly ownSend: string | undefined;
  /** Reads earlier rows; absent once there are none. */
  readonly onLoadOlder: (() => Promise<void>) | undefined;
  /** What stands after the rows: the line of what runs now, messages on their way. */
  readonly children?: React.ReactNode;
} & ChatRowActions) {
  const now = useNow(true, "minute");
  const listRef = useRef<HTMLDivElement>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [following, setFollowing] = useState(true);
  const [followedSend, setFollowedSend] = useState(ownSend);
  if (ownSend !== followedSend) {
    setFollowedSend(ownSend);
    if (ownSend) setFollowing(true);
  }
  // The last row the user had seen when they scrolled up; counting from it ignores rows loaded above.
  const [seenId, setSeenId] = useState<string | undefined>();
  const [pointerInside, setPointerInside] = useState(false);
  const lastId = rows.at(-1)?.id;
  const unseen = following ? 0 : rows.length - 1 - rows.findIndex((row) => row.id === seenId);

  function loadOlder() {
    if (!onLoadOlder || loadingOlder) return;
    setLoadingOlder(true);
    // Without a reply nothing is lost: scrolling up asks again.
    onLoadOlder()
      .catch(() => undefined)
      .finally(() => setLoadingOlder(false));
  }

  // Where the list last stood: only a move up from there is the user leaving the latest entries. A reply that grew
  // since the list was put at its end is not.
  const lastTop = useRef(0);
  function toLatest(list: HTMLElement) {
    list.scrollTop = list.scrollHeight;
    lastTop.current = list.scrollTop;
  }

  // Content that appears above (an earlier page, the loading row) moves the list down by its height, so what the
  // user was reading stays where it was. The browser's own scroll anchoring is off: not every engine has it.
  const firstId = rows[0]?.id;
  const above = useRef<{ firstId: string | undefined; loadingOlder: boolean; height: number }>(
    undefined,
  );
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const before = above.current;
    if (following) toLatest(list);
    else if (before && (before.firstId !== firstId || before.loadingOlder !== loadingOlder)) {
      list.scrollTop += list.scrollHeight - before.height;
      lastTop.current = list.scrollTop;
    }
    above.current = { firstId, loadingOlder, height: list.scrollHeight };
  });

  // Heights also change with no render here: code gets its colours, an image loads, a tool row opens, the pane is
  // resized.
  const contentRef = useRef<HTMLDivElement>(null);
  const onResize = useEffectEvent(() => {
    const list = listRef.current;
    if (!list) return;
    if (following) toLatest(list);
    else if (isAtLatest(list)) setFollowing(true);
    if (above.current) above.current.height = list.scrollHeight;
  });
  useEffect(() => {
    const list = listRef.current;
    const content = contentRef.current;
    if (!list || !content) return;
    const observer = new ResizeObserver(() => onResize());
    observer.observe(list);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    if (list.scrollTop <= OLDER_SLACK) loadOlder();
    const atBottom = isAtLatest(list);
    const movedUp = list.scrollTop < lastTop.current;
    lastTop.current = list.scrollTop;
    if (atBottom === following || (following && !movedUp)) return;
    setFollowing(atBottom);
    if (!atBottom) setSeenId(lastId);
  }

  // A row the user opens at the bottom is what they read next: it stays under the pointer instead of being pushed up.
  function onClickCapture(event: React.MouseEvent) {
    if (!following || !(event.target instanceof Element)) return;
    if (!event.target.closest('[aria-expanded="false"]')) return;
    setFollowing(false);
    setSeenId(lastId);
  }

  function jumpToLatest() {
    const list = listRef.current;
    if (list) toLatest(list);
    setFollowing(true);
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        role="region"
        aria-label="Conversation"
        data-slot="chat-stream"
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
        <div
          ref={contentRef}
          onClickCapture={onClickCapture}
          className="mx-auto mt-auto box-border flex w-full max-w-180 flex-col gap-4 px-5 pt-5 pb-10 text-body-xl"
        >
          {loadingOlder && (
            <div role="status" className="self-center text-label">
              <span className="chat-light">Loading earlier messages</span>
            </div>
          )}
          {rows.map((row, index) => {
            const before = rows[index - 1];
            return (
              <Fragment key={row.id}>
                {row.at > 0 && !(before && (before.at === 0 || sameDay(before.at, row.at))) && (
                  <time
                    dateTime={new Date(row.at).toISOString()}
                    className="self-center text-label text-fg-subtle"
                  >
                    {dayLabel(row.at, now)}
                  </time>
                )}
                <ChatRowView
                  row={row}
                  {...actions}
                  // Only the turn that ended last can be taken back.
                  onUndo={index === rows.length - 1 ? onUndo : undefined}
                />
              </Fragment>
            );
          })}
          {children}
        </div>
      </div>
      {unseen > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-2.5 left-1/2 flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-surface-popover pr-3 pl-2.5 text-label font-medium whitespace-nowrap text-fg shadow-overlay ring-[0.5px] ring-line focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <ArrowDown aria-hidden="true" className="size-3" strokeWidth={2.2} />
          {unseen === 1 ? "1 new message" : `${unseen} new messages`}
        </button>
      )}
    </div>
  );
}
