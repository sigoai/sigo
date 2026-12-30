import { expect, open, test } from "nsh/test";

import { brailleOpacity } from "./dot-motion.ts";
import { spaceMarkDots, tabLightDots, tailColumns } from "./dot-shapes.ts";
import { foldTailLabel } from "./FoldTail.tsx";
import { agentMarkState } from "./StateMark.tsx";

test("marks say what an agent does in words", async () => {
  const app = await open("./DotMarks.fixture.tsx", { width: 900, height: 640 });
  await app.waitFor("id:state-working");
  expect(app.shows("label:Needs you")).toBe(true);
  expect(app.shows("label:Working")).toBe(true);
  expect(app.shows("label:2 need you")).toBe(true);

  await app.press("id:work");
  await app.waitFor("label:1 needs you");
  await app.press("id:next");
  expect(app.shows("id:tab-light")).toBe(true);
});

test("working dots turn through the ten braille frames and wrap without fading", () => {
  const dots = Array.from({ length: 6 }, (_, dot) => brailleOpacity(dot));
  const frames = Array.from({ length: 11 }, (_, frame) =>
    String.fromCodePoint(
      0x2800 + dots.reduce((mask, row, bit) => mask | ((row[frame] ?? 0) << bit), 0),
    ),
  );
  expect(frames.join("")).toBe(
    "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f\u280b",
  );
});

test("the state of the core picks the mark", () => {
  expect(agentMarkState("In progress")).toBe("working");
  expect(agentMarkState("Error")).toBe("needs");
  expect(agentMarkState("")).toBe(null);
  expect(foldTailLabel(0, 0)).toBe("");
  expect(foldTailLabel(1, 3)).toBe("1 needs you, 3 working");
});

test("dots grow towards the corner, the thick end and the tab", () => {
  const corners = ["bottom-left", "bottom-right", "top-right", "top-left"] as const;
  const biggest = corners.map((corner) => {
    const dots = spaceMarkDots(corner).flat();
    const top = dots.reduce((a, b) => (b.r > a.r ? b : a));
    return [top.x > 12 ? "right" : "left", top.y > 12 ? "bottom" : "top"].join(" ");
  });
  expect(biggest).toEqual(["left bottom", "right bottom", "right top", "left top"]);

  const tail = tailColumns(11);
  expect((tail.at(-1)?.r ?? 0) > (tail[0]?.r ?? 0)).toBe(true);

  // The light stays between the front tab and its card, at every width of a tab.
  for (const width of [118, 226]) {
    const light = tabLightDots(width);
    expect(light.every(({ x, y, r }) => x > r && x + r < width && y > r && y + r < 9)).toBe(true);
    const top = light.reduce((a, b) => (b.r > a.r ? b : a));
    expect(top.y > 4.5 && Math.abs(top.x - width / 2) < 4).toBe(true);
  }
});
