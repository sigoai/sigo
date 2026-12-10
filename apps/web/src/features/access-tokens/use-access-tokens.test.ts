import { describe, expect, test } from "vitest";

import { accessTokensAvailable } from "./use-access-tokens.ts";

// Settings lists Personal access tokens only for a session that can manage them (decision 0100, SIGO-532 review).

describe("accessTokensAvailable", () => {
  test("hidden when signed out, listed while signed in or still loading", () => {
    expect(accessTokensAvailable({ kind: "signed_out" })).toBe(false);
    expect(accessTokensAvailable({ kind: "pending" })).toBe(true);
    expect(accessTokensAvailable({ kind: "signed_in" })).toBe(true);
  });

  test("hidden for a Desktop agent-mode session, which is itself a Personal access token", () => {
    expect(accessTokensAvailable({ kind: "signed_in", credential: "personal_access_token" })).toBe(
      false,
    );
  });
});
