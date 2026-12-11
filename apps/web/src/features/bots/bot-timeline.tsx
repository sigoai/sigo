import { ArrowDown } from "lucide-react";
import {
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type UIEvent,
  type WheelEvent,
} from "react";
import { useStickToBottom } from "use-stick-to-bottom";

import { Button } from "../../ui/index.ts";

export interface BotTimelineHandle {
  scrollToTask(taskId: string): void;
  pauseFollowing(): void;
}

export function BotTimeline({
  children,
  ref,
}: {
  readonly children: ReactNode;
  readonly ref?: Ref<BotTimelineHandle>;
}) {
  const intent = useRef({ detached: false, top: 0 });
  const [detached, setDetached] = useState(false);
  const { scrollRef, contentRef, scrollToBottom, stopScroll } = useStickToBottom({
    initial: "instant",
    resize: "instant",
    // The library's near-bottom tolerance is 70px. Keep a detached reader in place
    // even if they scroll partway back toward the end.
    targetScrollTop: (bottom, { scrollElement }) =>
      intent.current.detached ? scrollElement.scrollTop : bottom,
  });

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
    const previousTop = intent.current.top;
    intent.current.top = scrollTop;
    // Allow for fractional scrollTop and use-stick-to-bottom's one-pixel inset.
    if (scrollHeight - clientHeight - scrollTop <= 2) {
      if (intent.current.detached) jumpToLatest();
    } else if (scrollTop < previousTop) {
      detach();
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

  useImperativeHandle(ref, () => ({
    pauseFollowing: detach,
    scrollToTask(taskId) {
      const container = scrollRef.current;
      if (!container) return;
      const cards = container.querySelectorAll<HTMLElement>(
        `[data-slot="bot-decision-card"][data-task-id="${CSS.escape(taskId)}"]`,
      );
      const target = cards[cards.length - 1];
      if (!target) return;
      detach();
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.focus({ preventScroll: true });
    },
  }));

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onWheelCapture={onWheelCapture}
        data-slot="bot-timeline-scroll"
        className="flex min-h-0 flex-1 flex-col overflow-auto"
      >
        <div
          ref={contentRef}
          className="mx-auto mt-auto flex w-full max-w-170 flex-none flex-col gap-4 px-8 pt-4 pb-4"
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
