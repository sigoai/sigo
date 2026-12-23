import { expect, open, test } from "nsh/test";

import { spaceMarkDots, tabGlowDots, tailColumns } from "./dot-shapes.ts";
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

  // The first tab ends at its card, so its light is shorter at the left than another one's.
  const reach = (first: boolean) => Math.min(...tabGlowDots(180, first).map((dot) => dot.x));
  expect(reach(true) > reach(false)).toBe(true);
  // Level with the names the dots lie between this tab and the icon of the next one, 12 beside it.
  const glow = tabGlowDots(180, false);
  const level = glow.filter((dot) => Math.abs(dot.y - 22) < 8);
  const beside = level.map((dot) => (dot.x < 90 ? -dot.x : dot.x - 180));
  expect(beside.every((away) => away > 0 && away < 11)).toBe(true);
  // The row above and the row below go on in the ones at the sides.
  expect(new Set(glow.map((dot) => dot.y.toFixed(1))).size).toBe(8);
});
