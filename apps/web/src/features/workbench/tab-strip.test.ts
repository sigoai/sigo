import { describe, expect, it } from "vitest";

import { hiddenEdges, revealScrollLeft } from "./tab-strip.ts";

describe("hiddenEdges", () => {
  it("reports no hidden edge when the tabs fit", () => {
    expect(hiddenEdges({ scrollLeft: 0, clientWidth: 456, scrollWidth: 456 })).toEqual({
      start: false,
      end: false,
    });
  });

  it("reports the edges tabs hide past while scrolled", () => {
    expect(hiddenEdges({ scrollLeft: 0, clientWidth: 273, scrollWidth: 337 })).toEqual({
      start: false,
      end: true,
    });
    expect(hiddenEdges({ scrollLeft: 30, clientWidth: 273, scrollWidth: 337 })).toEqual({
      start: true,
      end: true,
    });
    // A fractional scroll position at the far end still counts as the end.
    expect(hiddenEdges({ scrollLeft: 63.5, clientWidth: 273, scrollWidth: 337 })).toEqual({
      start: true,
      end: false,
    });
  });
});

describe("revealScrollLeft", () => {
  const strip = { scrollLeft: 100, clientWidth: 300 };

  it("leaves a tab that is already clear of both fades", () => {
    expect(revealScrollLeft(strip, 150, 120, 24)).toBeUndefined();
  });

  it("scrolls back so a tab hidden past the start clears the fade", () => {
    expect(revealScrollLeft(strip, 110, 120, 24)).toBe(86);
  });

  it("scrolls forward so a tab hidden past the end clears the fade", () => {
    expect(revealScrollLeft(strip, 300, 120, 24)).toBe(144);
  });

  it("shows the start of a tab wider than the strip", () => {
    expect(revealScrollLeft(strip, 50, 400, 24)).toBe(26);
  });
});
