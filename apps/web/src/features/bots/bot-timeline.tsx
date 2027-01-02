import { ArrowDown } from "lucide-react";
import {
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type UIEvent,
  type WheelEvent,
} from "react";
import { useStickToBottom } from "use-stick-to-bottom";

import { Button, thinScrollPointer } from "../../ui/index.ts";
import { showMessage } from "./linked-message.ts";
import type { LinkedMessage } from "./use-bot-page-links.ts";

export interface BotTimelineHandle {
  scrollToTask(taskId: string): void;
  pauseFollowing(): void;
  /** What the person sends is where they look. */
  jumpToLatest(): void;
}

/** The scroll event comes with the next frame after the change, later on a busy computer. */
const JUST_CHANGED_MS = 100;

export function BotTimeline({
  children,
  linked,
  message,
  ref,
}: {
  readonly children: ReactNode;
  readonly linked?: string | undefined;
  /** The message to go to. It wins over the newest one. */
  readonly message?: LinkedMessage | undefined;
  readonly ref?: Ref<BotTimelineHandle>;
}) {
  const intent = useRef({ detached: false, top: 0, changedAt: -Infinity });
  const [detached, setDetached] = useState(false);
  const { scrollRef, contentRef, scrollToBottom, stopScroll } = useStickToBottom({
    initial: "instant",
    resize: "instant",
    // The library's near-bottom tolerance is 70px. Keep a detached reader in place
    // even if they scroll partway back toward the end.
    targetScrollTop: (bottom, { scrollElement }) =>
      intent.current.detached ? scrollElement.scrollTop : bottom,
  });

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new MutationObserver(() => {
      intent.current.changedAt = performance.now();
    });
    observer.observe(content, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [contentRef]);

  function detach() {
    intent.current.detached = true;
    setDetached(true);
    stopScroll();
  }

  function jumpToLatest() {
    intent.current.detached = false;
    setDetached(false);
    void scrollToBottom("instant");
  }

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
    const { top: previousTop, changedAt } = intent.current;
    intent.current.top = scrollTop;
    // Allow for fractional scrollTop and use-stick-to-bottom's one-pixel inset.
    if (scrollHeight - clientHeight - scrollTop <= 2) {
      if (intent.current.detached) jumpToLatest();
    } else if (intent.current.detached) {
      detach();
    } else if (scrollTop < previousTop) {
      // A line that goes before the next one comes lets the browser move the list up for a moment. Nobody scrolled.
      if (performance.now() - changedAt < JUST_CHANGED_MS) jumpToLatest();
      else detach();
    }
  }

  function onWheelCapture(event: WheelEvent<HTMLDivElement>) {
    const { clientHeight, scrollHeight } = event.currentTarget;
    if (
      event.deltaY < 0 &&
      -event.deltaY >= Math.abs(event.deltaX) &&
      scrollHeight > clientHeight
    ) {
      detach();
    }
  }

  const showDecision = useEffectEvent(() => {
    const target = scrollRef.current?.querySelector<HTMLElement>("[data-linked-decision]");
    if (!target) return;
    detach();
    target.scrollIntoView({ block: "start" });
    if (target.firstElementChild instanceof HTMLElement)
      target.firstElementChild.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    if (linked) showDecision();
  }, [linked]);

  const showLinked = useEffectEvent(() => {
    const root = scrollRef.current;
    if (!root || !message) return;
    message.onShown();
    if (!message.found) return;
    // The scroll that follows offers the way back to the newest one.
    intent.current.detached = true;
    stopScroll();
    showMessage(root, message.seq);
  });
  const messageSeq = message?.seq;
  useLayoutEffect(() => {
    if (messageSeq) showLinked();
  }, [messageSeq]);

  useImperativeHandle(ref, () => ({
    pauseFollowing: detach,
    jumpToLatest,
    scrollToTask(taskId) {
      const container = scrollRef.current;
      if (!container) return;
      const cards = container.querySelectorAll<HTMLElement>(
        `[data-task-id="${CSS.escape(taskId)}"] > *`,
      );
      const target = cards[cards.length - 1];
      if (!target) return;
      detach();
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.focus({ preventScroll: true });
    },
  }));

  return (
    <div data-slot="bot-timeline" className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onWheelCapture={onWheelCapture}
        data-slot="bot-timeline-scroll"
        // The one scrollbar of the app (rule M20), stronger while the list is scrolled back.
        data-scrolled-back={detached ? "" : undefined}
        {...thinScrollPointer}
        // Positioned, so what is placed or hidden inside scrolls and is cut off with it.
        className="chat-scroll thin-scroll relative flex min-h-0 flex-1 flex-col overflow-auto"
      >
        <div
          ref={contentRef}
          // The session Chat's reading column (ChatThread and DeskBotChat boards): at most 720 with 20px gutters.
          className="mx-auto mt-auto box-border flex w-full max-w-180 flex-none flex-col gap-4 px-5 pt-5 pb-4"
        >
          {children}
        </div>
      </div>
      {detached && (
        <Button
          className="absolute bottom-0 left-1/2 z-10 -translate-x-1/2"
          variant="float"
          size="small"
          type="button"
          leftIcon={<ArrowDown aria-hidden="true" />}
          onClick={jumpToLatest}
        >
          Jump to latest
        </Button>
      )}
    </div>
  );
}
