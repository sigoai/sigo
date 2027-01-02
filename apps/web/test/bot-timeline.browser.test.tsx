import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { BotTimeline } from "../src/features/bots/bot-timeline.tsx";

import "../src/styles.css";

// Only a real layout moves the list when its content gets shorter.

afterEach(cleanup);

const timeline = (last?: string) => (
  <BotTimeline>
    <div style={{ height: 900 }}>Earlier</div>
    {last && <div style={{ height: 20 }}>{last}</div>}
  </BotTimeline>
);
/** Longer than a change counts as the reason of a scroll. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function open() {
  const { container, rerender } = render(timeline("Thinking"));
  Object.assign(container.style, { display: "flex", flexDirection: "column", height: "300px" });
  const list = container.querySelector<HTMLElement>('[data-slot="bot-timeline-scroll"]')!;
  // WebKit of Desktop does not hold the text in place by itself.
  list.style.overflowAnchor = "none";
  await settle();
  return {
    list,
    fromEnd: () => list.scrollHeight - list.clientHeight - list.scrollTop,
    leadsBack: () => container.textContent.includes("Jump to latest"),
    show: (last?: string) => rerender(timeline(last)),
  };
}

test("the list stays at the end when one line goes before the next one comes", async () => {
  const { list, fromEnd, leadsBack, show } = await open();
  const before = list.scrollTop;
  show();
  // The browser moves the list up here, and says so only with the next frame.
  expect(list.scrollTop).toBeLessThan(before);
  show("Once upon a time");
  await settle();
  expect(leadsBack()).toBe(false);
  expect(fromEnd()).toBeLessThanOrEqual(2);
});

test("a reader who scrolled up stays where they are", async () => {
  const { list, leadsBack, show } = await open();
  list.scrollTo({ top: 100, behavior: "instant" });
  await settle();
  expect(leadsBack()).toBe(true);
  show("Once upon a time");
  await settle();
  expect(list.scrollTop).toBe(100);
});
