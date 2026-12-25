import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";

import { animate, transitions, useMotionValue, useReducedMotion } from "../../ui/motion/index.ts";
import {
  botPanelGeometry,
  clampBotHomeWidth,
  type BotPanelGeometry,
  type BotPanelPlacement,
} from "./bot-page-geometry.ts";
import { BOT_PAGE_GAP, setBotHomeWidth, useBotHomeWidth } from "./bot-panel-store.ts";

const KEY_STEP = 16;
const KEY_STEP_LARGE = 48;

/** The width of an element. A page that is not shown has none, and keeps the last one. */
export function useShownWidth(ref: RefObject<HTMLElement | null>): number | undefined {
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** The left edge of Bot home: dragged, or moved with the arrow keys. */
export function useBotHomeResize(pageWidth: number | undefined) {
  const saved = useBotHomeWidth();
  const [drag, setDrag] = useState<{
    readonly startX: number;
    readonly startWidth: number;
    readonly width: number;
    readonly placement: BotPanelPlacement;
  }>();
  const geometry: BotPanelGeometry = botPanelGeometry(
    pageWidth,
    drag?.width ?? saved,
    drag?.placement,
  );

  function finish() {
    if (!drag) return;
    setBotHomeWidth(drag.width);
    setDrag(undefined);
  }

  return {
    geometry,
    dragging: drag !== undefined,
    handle: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const { width, placement } = geometry;
        setDrag({ startX: event.clientX, startWidth: width, width, placement });
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        if (!drag) return;
        const width = clampBotHomeWidth(
          drag.startWidth + drag.startX - event.clientX,
          geometry.maxWidth,
        );
        setDrag({ ...drag, width });
      },
      // Also comes after a release, and when the system takes the pointer away.
      onLostPointerCapture: finish,
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
        const width = geometry.width + (event.key === "ArrowLeft" ? step : -step);
        setBotHomeWidth(clampBotHomeWidth(width, geometry.maxWidth));
      },
    },
  };
}

/**
 * Slides Bot home in and out, and gives the conversation what is left. A press while it moves turns it around where it is; another Bot, and
 * Reduce motion, change it at once.
 */
export function useBotPanelMotion(
  open: boolean,
  { placement, width, inset }: BotPanelGeometry,
  /** Which Bot the page shows. */
  subject: string,
) {
  const conversation = useRef<HTMLElement>(null);
  const home = useRef<HTMLElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const progress = useMotionValue(open ? 1 : 0);
  const reducedMotion = useReducedMotion();
  const shownSubject = useRef(subject);

  // Drawn on the three elements themselves: a variable on the page would restyle the whole conversation.
  useLayoutEffect(() => {
    const draw = (value: number) => {
      // Visible from the start of the way in: a hidden element cannot take the keyboard.
      const visibility = open || value > 0 ? "" : "hidden";
      const beside = placement === "beside" ? value * (width + BOT_PAGE_GAP) : 0;
      if (conversation.current) conversation.current.style.right = `${BOT_PAGE_GAP + beside}px`;
      if (home.current) {
        home.current.style.transform =
          value === 1 ? "" : `translate3d(${(1 - value) * (width + inset)}px, 0, 0)`;
        home.current.style.visibility = visibility;
      }
      if (veil.current) {
        veil.current.style.opacity = String(value);
        veil.current.style.visibility = visibility;
      }
    };
    draw(progress.get());
    return progress.on("change", draw);
  }, [progress, open, placement, width, inset]);

  useLayoutEffect(() => {
    const target = open ? 1 : 0;
    const sameSubject = shownSubject.current === subject;
    shownSubject.current = subject;
    if (progress.get() === target && !progress.isAnimating()) return;
    if (reducedMotion || !sameSubject) {
      progress.jump(target);
      return;
    }
    const motion = animate(progress, target, open ? transitions.railEnter : transitions.railExit);
    return () => motion.stop();
  }, [open, subject, reducedMotion, progress]);

  return { conversation, home, veil };
}
