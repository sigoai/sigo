import { describe, expect, test } from "vitest";

import { CodingPlanNotFound, loginShellCodingPlanLaunch } from "../src/host-login-shell.ts";

describe("coding plan launch through the login shell (ADR-0057)", () => {
  test("a coding plan that discovery did not find fails with a typed CodingPlanNotFound", () => {
    const launch = loginShellCodingPlanLaunch(() => []);

    let thrown: unknown;
    try {
      launch({ adapter: "codex-app-server", args: [], env: {} });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(CodingPlanNotFound);
    expect(thrown).toMatchObject({ adapter: "codex-app-server" });
  });
});
