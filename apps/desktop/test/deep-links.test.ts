import { describe, expect, it, vi } from "vitest";

import {
  parseWorkspaceJoinDeepLink,
  parseWorkspaceResourceDeepLink,
  routeDesktopDeepLink,
  workspaceJoinWorkbenchUrl,
  workspaceResourceWorkbenchUrl,
} from "../src/deep-links.ts";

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

describe("Workspace Document deep links (ADR-0069)", () => {
  it("parses and routes Document deep links directly to the Desktop workbench URL", () => {
    const raw =
      "sh.sigo.desktop:/?workspaces=ws-payments&document=checkout-runbook-abcdef012345&service=https%3A%2F%2Fapi.sigo.sh";
    const parsed = parseWorkspaceResourceDeepLink(raw);
    expect(parsed).toEqual({
      workspaces: "ws-payments",
      document: "checkout-runbook-abcdef012345",
      service: "https://api.sigo.sh",
    });
    expect(workspaceResourceWorkbenchUrl("sigo-local://workbench/", parsed!)).toBe(
      "sigo-local://workbench/?workspaces=ws-payments&document=checkout-runbook-abcdef012345&service=https%3A%2F%2Fapi.sigo.sh",
    );

    const openJoin = vi.fn();
    const openResource = vi.fn();
    const handleAccount = vi.fn();
    routeDesktopDeepLink(raw, "sigo-local://workbench/", {
      openJoin,
      openResource,
      handleAccount,
    });
    expect(openResource).toHaveBeenCalledWith(
      "sigo-local://workbench/?workspaces=ws-payments&document=checkout-runbook-abcdef012345&service=https%3A%2F%2Fapi.sigo.sh",
    );
    expect(openJoin).not.toHaveBeenCalled();
    expect(handleAccount).not.toHaveBeenCalled();
  });

  it("supports double-slash open host and drops unsafe query params", () => {
    expect(
      parseWorkspaceResourceDeepLink(
        "sh.sigo.desktop://open?workspaces=ws-1&document=guide-abcdef012345&service=javascript:alert(1)",
      ),
    ).toEqual({
      workspaces: "ws-1",
      document: "guide-abcdef012345",
    });
    expect(
      parseWorkspaceResourceDeepLink("sh.sigo.desktop:/?document=guide-abcdef012345"),
    ).toBeUndefined();
    expect(
      parseWorkspaceResourceDeepLink("sh.sigo.desktop:/auth/callback?workspaces=ws-1"),
    ).toBeUndefined();
  });
});
