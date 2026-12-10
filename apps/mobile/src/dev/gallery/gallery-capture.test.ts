import { describe, expect, it } from "vitest";

import { matchGalleryLabel, parseCaptureLink } from "./gallery-capture.ts";

describe("Gallery capture link", () => {
  it("reads the component, board state, scheme and width", () => {
    expect(
      parseCaptureLink(
        "sigo://dev/gallery/capture?component=RequestCard&state=platform%3Dios+requestMode%3Doptions&scheme=light&width=390",
      ),
    ).toEqual({
      kind: "state",
      component: "RequestCard",
      state: "platform=ios requestMode=options",
      scheme: "light",
      width: 390,
    });
  });

  it("without a component it is the blank capture screen; other links are not capture links", () => {
    expect(parseCaptureLink("sigo://dev/gallery/capture")).toEqual({ kind: "blank" });
    expect(parseCaptureLink("sigo://dev/gallery")).toBeUndefined();
    expect(parseCaptureLink(null)).toBeUndefined();
  });

  it("a malformed percent escape is not a capture link instead of throwing", () => {
    expect(
      parseCaptureLink("sigo://dev/gallery/capture?component=%E0%A4%A&state="),
    ).toBeUndefined();
    expect(parseCaptureLink("sigo://dev/gallery/capture?component=Badge&state=%")).toBeUndefined();
  });

  it("defaults to the dark scheme and the screen width", () => {
    expect(parseCaptureLink("sigo://dev/gallery/capture?component=Badge&state=")).toEqual({
      kind: "state",
      component: "Badge",
      state: "",
      scheme: "dark",
      width: undefined,
    });
  });
});

describe("Gallery state label matching", () => {
  const labels = [
    "platform=ios, kind=guardrail, state=open",
    "platform=ios, kind=delivery, preview=ready",
    "platform=ios, state=stale",
    "Only request, just started waiting (others=0)",
  ];

  it("picks the label whose axis=value pairs all agree with the board state, preferring the most specific", () => {
    expect(matchGalleryLabel(labels, "platform=ios kind=guardrail state=open viewer=owner")).toBe(
      "platform=ios, kind=guardrail, state=open",
    );
    expect(matchGalleryLabel(labels, "platform=ios kind=guardrail state=stale")).toBe(
      "platform=ios, state=stale",
    );
  });

  it("a label that contradicts the board state, or shares no axis with it, does not match", () => {
    expect(matchGalleryLabel(labels, "platform=ios kind=question state=resolved")).toBeUndefined();
    expect(matchGalleryLabel(labels, "others=1")).toBeUndefined();
  });
});
