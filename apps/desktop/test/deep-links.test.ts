import { describe, expect, it } from "vitest";

import { parseWorkspaceJoinDeepLink, workspaceJoinWorkbenchUrl } from "../src/deep-links.ts";

describe("Workspace join deep links", () => {
  it("parses single-slash and double-slash join deep links with an optional service origin", () => {
    expect(parseWorkspaceJoinDeepLink("sh.sigo.desktop:/join/tok_abc-123")).toEqual({
      token: "tok_abc-123",
    });
    expect(
      parseWorkspaceJoinDeepLink(
        "sh.sigo.desktop://join/tok_abc-123?service=https%3A%2F%2Fapi.staging.sigo.sh",
      ),
    ).toEqual({
      token: "tok_abc-123",
      service: "https://api.staging.sigo.sh",
    });
  });

  it("drops invalid service origins and rejects unrelated or malformed deep links", () => {
    expect(
      parseWorkspaceJoinDeepLink("sh.sigo.desktop:/join/tok_abc?service=javascript:alert(1)"),
    ).toEqual({ token: "tok_abc" });

    expect(parseWorkspaceJoinDeepLink("sh.sigo.desktop:/auth/callback#code=1")).toBeUndefined();
    expect(parseWorkspaceJoinDeepLink("sh.sigo.desktop:/join/")).toBeUndefined();
    expect(parseWorkspaceJoinDeepLink("sh.sigo.desktop:/join/../secret")).toBeUndefined();
    expect(parseWorkspaceJoinDeepLink("sh.sigo.desktop:/join/a/b")).toBeUndefined();
    expect(parseWorkspaceJoinDeepLink("https://sigo.sh/join/tok_abc")).toBeUndefined();
    expect(parseWorkspaceJoinDeepLink("not a url")).toBeUndefined();
  });

  it("maps a parsed join deep link to the local workbench route", () => {
    expect(
      workspaceJoinWorkbenchUrl("sigo-local://workbench/", {
        token: "tok_abc-123",
        service: "https://api.sigo.sh",
      }),
    ).toBe("sigo-local://workbench/join/tok_abc-123?service=https%3A%2F%2Fapi.sigo.sh");
  });
});
