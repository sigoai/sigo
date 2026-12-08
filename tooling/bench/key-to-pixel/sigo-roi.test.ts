import { describe, expect, it } from "vitest";

import { formatRoi, paneRoi } from "./sigo-roi.ts";

const window = { outerWidth: 1280, outerHeight: 860, innerWidth: 1280, innerHeight: 773 };

describe("paneRoi", () => {
  it("offsets the pane by the browser chrome and shrinks it by the inset", () => {
    const roi = paneRoi(window, { x: 260.5, y: 48.2, width: 500, height: 700 });
    expect(roi).toEqual({ x: 265, y: 140, width: 491, height: 691 });
    expect(formatRoi(roi)).toBe("265,140,491,691");
  });

  it("rejects panes that leave no room for a ROI or fall outside the window", () => {
    expect(() => paneRoi(window, { x: 0, y: 0, width: 30, height: 700 })).toThrow(/too small/);
    expect(() => paneRoi(window, { x: 1000, y: 0, width: 400, height: 700 })).toThrow(/past/);
  });
});
