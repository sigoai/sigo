import { describe, expect, it } from "vitest";

import { takeoverConflictMessage, takeoverFailureMessage } from "./terminal-takeover.ts";

describe("takeoverConflictMessage", () => {
  it("explains that input was already written when local host writes before arbitration", () => {
    expect(takeoverConflictMessage(true)).toBe(
      "Another device just took control. This input was already written to the terminal and will not be sent again; type here to take control back.",
    );
  });

  it("explains that input was not sent when remote host waits for lease", () => {
    expect(takeoverConflictMessage(false)).toBe(
      "Another device just took control. This input was not sent; type here to take control back.",
    );
  });

  it("defaults to not-sent wording when path is unknown", () => {
    expect(takeoverConflictMessage(undefined)).toContain("This input was not sent");
  });
});

describe("takeoverFailureMessage", () => {
  it("uses conflict wording on 409", () => {
    expect(takeoverFailureMessage(true, true)).toBe(takeoverConflictMessage(true));
    expect(takeoverFailureMessage(true, false)).toBe(takeoverConflictMessage(false));
  });

  it("asks the user to retry on other failures", () => {
    expect(takeoverFailureMessage(false, true)).toBe("Could not take control. Please try again.");
  });
});
