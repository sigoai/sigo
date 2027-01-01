// The part of a decision card that scrolls between its title and its buttons, and the way to its end (rule A8).
import { formatLinesBelow, type TextReading } from "@sigo/bots/headless";
import { ArrowDown } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";

import { CardQuietButton } from "./decision-card-parts.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";

/** In a very low window about four lines stay, and the whole card scrolls instead. */
const LEAST_HEIGHT = 80;
const LINE_HEIGHT = 20;

/** Give it another `key` for another text: it starts at the first line. */
export function CardReading({
  ref,
  reading: { linesBelow, report },
  children,
}: {
  readonly ref: RefObject<HTMLDivElement | null>;
  readonly reading: TextReading;
  readonly children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [least, setLeast] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const measure = useEffectEvent(() => {
    const scroller = ref.current;
    if (!scroller || !content.current) return;
    const { clientHeight, scrollHeight, scrollTop } = scroller;
    setLeast(Math.min(LEAST_HEIGHT, content.current.offsetHeight));
    setScrolled(scrollTop > 0);
    report({
      height: clientHeight,
      contentHeight: scrollHeight,
      offset: scrollTop,
      lineHeight: LINE_HEIGHT,
    });
  });
  useEffect(() => {
    const scroller = ref.current;
    if (!scroller || !content.current) return;
    const look = () => measure();
    look();
    const observer = new ResizeObserver(look);
    observer.observe(scroller);
    observer.observe(content.current);
    scroller.addEventListener("scroll", look, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", look);
    };
  }, [ref]);
  const scrolls = scrolled || linesBelow > 0;
  return (
    <div
      ref={ref}
      {...thinScrollPointer}
      {...(scrolls && { role: "group", "aria-label": "Request", tabIndex: 0 })}
      data-slot="card-reading"
      data-above={scrolled || undefined}
      data-below={linesBelow > 0 || undefined}
      style={{ minHeight: least }}
      className="card-reading thin-scroll max-h-[60dvh] overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <div ref={content} className="flex flex-col">
        {children}
      </div>
    </div>
  );
}

/** Says how much is left to read before the answer, and goes to the end. */
export function CardReadOn({
  id,
  text,
  reading: { read, linesBelow },
}: {
  readonly id: string;
  readonly text: RefObject<HTMLDivElement | null>;
  readonly reading: TextReading;
}) {
  if (read || linesBelow === 0) return null;
  return (
    <CardQuietButton
      id={id}
      onClick={() => {
        const scroller = text.current;
        if (!scroller) return;
        scroller.scrollTo({ top: scroller.scrollHeight });
        // The button goes away; the card has the focus, so its key works.
        scroller.closest("section")?.focus({ preventScroll: true });
      }}
    >
      {formatLinesBelow(linesBelow)}
      <ArrowDown aria-hidden="true" className="size-3.5" />
    </CardQuietButton>
  );
}
