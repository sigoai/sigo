import { describe, expect, it } from "vitest";

import { emptyArtDots, emptyArtSvg } from "./empty-art.ts";

describe("empty page picture", () => {
  it("keeps the dots of a page shape inside the circle of the mark", () => {
    const dots = emptyArtDots("tasks", "light");
    expect(dots.length).toBeGreaterThan(150);
    for (const { x, y, r } of dots) {
      expect(Math.hypot(x - 12, y - 12) + r).toBeLessThanOrEqual(10.52);
    }
  });

  it("ends the ground of the mark above the title of the page", () => {
    expect(Math.max(...emptyArtDots("mark", "dark").map(({ y }) => y))).toBeLessThan(25);
  });

  it("keeps the ground fainter than the shape", () => {
    const dots = emptyArtDots("tasks", "dark");
    const [largest] = dots.toSorted((a, b) => b.r - a.r);
    const [smallest] = dots.toSorted((a, b) => a.r - b.r);
    expect([largest?.opacity, smallest?.opacity]).toEqual([1, 0.6]);
  });

  it("draws a file with one circle per dot", () => {
    const svg = emptyArtSvg("terminal", "dark");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg.match(/<circle /g)).toHaveLength(emptyArtDots("terminal", "dark").length);
  });
});
