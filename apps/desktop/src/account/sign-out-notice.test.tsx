import { expect, test } from "nsh/test";

import { unreachedComputersMessage } from "./sign-out-notice.ts";

test("the sign-out notice names every computer that was not told, and says what to do", () => {
  expect(unreachedComputersMessage(["Studio", "vps-tokyo"])).toBe(
    "Could not reach Studio, vps-tokyo. This computer can no longer connect, but it stays in the device list there until you remove it.",
  );
});
