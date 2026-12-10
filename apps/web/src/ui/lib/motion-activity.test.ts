import { afterEach, describe, expect, test, vi } from "vitest";

import { startMotionActivity } from "./motion-activity.ts";

describe("startMotionActivity", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("pauses decorative motion while the window is unfocused or hidden and clears it on return", () => {
    const root = document.createElement("html");
    let focused = true;
    let hidden = false;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);

    const stop = startMotionActivity(root);
    expect(root.dataset.motionPaused).toBeUndefined();

    focused = false;
    window.dispatchEvent(new Event("blur"));
    expect(root.dataset.motionPaused).toBe("");

    focused = true;
    window.dispatchEvent(new Event("focus"));
    expect(root.dataset.motionPaused).toBeUndefined();

    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(root.dataset.motionPaused).toBe("");

    stop();
    expect(root.dataset.motionPaused).toBeUndefined();
    hidden = true;
    window.dispatchEvent(new Event("blur"));
    expect(root.dataset.motionPaused).toBeUndefined();
  });

  test("starts paused when the page opens in the background", () => {
    const root = document.createElement("html");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const stop = startMotionActivity(root);
    expect(root.dataset.motionPaused).toBe("");
    stop();
  });
});
