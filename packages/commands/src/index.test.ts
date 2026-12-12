import { describe, expect, it } from "vitest";

import { COMMANDS_PACKAGE } from "./index.ts";

describe("@sigo/commands", () => {
  it("exposes its package name", () => {
    expect(COMMANDS_PACKAGE).toBe("@sigo/commands");
  });
});
