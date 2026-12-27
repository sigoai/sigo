import { expect, type Locator } from "@playwright/test";

// Scrolling moves the content and nothing else. Specs run with reduced motion, which skips layout animations, so an
// animation that takes scrolling for a move shows only here, where motion is on.

/** Layout reports offsets in whole pixels, so elements in place may differ by the rounding. */
const ROUNDING_PX = 2;

/** Records, frame by frame, how far any element that matches `item` is drawn from its place in the content. */
async function watchDisplacement(scroller: Locator, item: string) {
  const recorder = await scroller.evaluateHandle((root: HTMLElement, selector) => {
    const state = { frames: 0, worst: 0, item: "", stopped: false };
    /** Where layout puts `element` in the scrolled content: transforms and running `top` transitions do not count. */
    const place = (element: HTMLElement) => {
      let x = 0;
      let y = 0;
      let node: Element | null = element;
      while (node instanceof HTMLElement && node !== root && root.contains(node)) {
        const { left, top } = node.style;
        x += left.endsWith("px") ? parseFloat(left) : node.offsetLeft;
        y += top.endsWith("px") ? parseFloat(top) : node.offsetTop;
        node = node.offsetParent;
      }
      if (node === root) return { x, y };
      // An unpositioned scroller: the offsets count from an element around it.
      return { x: x - root.offsetLeft - root.clientLeft, y: y - root.offsetTop - root.clientTop };
    };
    const sample = () => {
      if (state.stopped) return;
      const origin = root.getBoundingClientRect();
      for (const element of root.querySelectorAll<HTMLElement>(selector)) {
        const drawn = element.getBoundingClientRect();
        const { x, y } = place(element);
        const distance = Math.max(
          Math.abs(drawn.left - origin.left - root.clientLeft + root.scrollLeft - x),
          Math.abs(drawn.top - origin.top - root.clientTop + root.scrollTop - y),
        );
        if (distance <= state.worst) continue;
        state.worst = distance;
        state.item = element.textContent.trim().slice(0, 60);
      }
      state.frames += 1;
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    return state;
  }, item);
  return {
    read: () => recorder.evaluate(({ frames, worst, item: name }) => ({ frames, worst, name })),
    stop: () =>
      recorder.evaluate((state) => {
        state.stopped = true;
      }),
  };
}

/** Turns the mouse wheel over the middle of `scroller` and waits until it has scrolled. */
async function wheel(scroller: Locator, deltaY: number) {
  const before = await scroller.evaluate((element) => element.scrollTop);
  const bounds = await scroller.boundingBox();
  if (!bounds) throw new Error("Nothing to scroll over");
  const { mouse } = scroller.page();
  await mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  for (let step = 0; step < 12; step += 1) await mouse.wheel(0, deltaY / 12);
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before + 100);
}

/**
 * Turns motion on, scrolls `scroller` with the mouse wheel, and fails when an element that matches `item` is drawn away
 * from its place at any time. `afterwards` can do more while the elements are still watched, such as a change that
 * renders them again.
 */
export async function expectStillWhileScrolling(
  scroller: Locator,
  item: string,
  { deltaY = 480, afterwards }: { deltaY?: number; afterwards?: () => Promise<void> } = {},
) {
  await scroller.page().emulateMedia({ reducedMotion: "no-preference" });
  await expect(scroller.locator(item).first()).toBeVisible();
  const displacement = await watchDisplacement(scroller, item);
  await wheel(scroller, deltaY);
  await afterwards?.();
  // An animation that the last frame of scrolling started needs a few frames to show.
  const { frames: scrolled } = await displacement.read();
  await expect.poll(async () => (await displacement.read()).frames).toBeGreaterThan(scrolled + 10);
  const { worst, name } = await displacement.read();
  await displacement.stop();
  expect(worst, `"${name}" is drawn away from its place, in pixels`).toBeLessThan(ROUNDING_PX);
}
