import { describe, expect, test } from "vitest";

import { isAccountProxyPath, isPublicAccountProxyPath } from "../src/account-proxy.ts";

// Paths the renderer may send through the main-process Account proxy (ADR-0014): the Account bearer never reaches the
// renderer, so the proxy only forwards the routes the workbench needs.

describe("isAccountProxyPath", () => {
  test("allows Cloud, Environment, webhook, and Space routes", () => {
    expect(isAccountProxyPath("/v1/cloud/environments")).toBe(true);
    expect(isAccountProxyPath("/v1/environments/abc/snapshot")).toBe(true);
    expect(isAccountProxyPath("/v1/webhooks/routes/x")).toBe(true);
    expect(isAccountProxyPath("/v1/spaces")).toBe(true);
    expect(isAccountProxyPath("/v1/spaces/s1/members")).toBe(true);
    expect(isAccountProxyPath("/v1/spaces/inbox")).toBe(true);
    expect(isAccountProxyPath("/v1/spaces/inbox/notifications/n1/read")).toBe(true);
  });

  test("allows exactly the three Personal access token management routes", () => {
    expect(isAccountProxyPath("/api/auth/personal-access-token/list")).toBe(true);
    expect(isAccountProxyPath("/api/auth/personal-access-token/create")).toBe(true);
    expect(isAccountProxyPath("/api/auth/personal-access-token/revoke")).toBe(true);
  });

  test("refuses other account routes and lookalike paths", () => {
    expect(isAccountProxyPath("/api/auth/delete-user")).toBe(false);
    expect(isAccountProxyPath("/api/auth/get-session")).toBe(false);
    expect(isAccountProxyPath("/api/auth/personal-access-token/list/extra")).toBe(false);
    expect(isAccountProxyPath("/api/auth/personal-access-token/list?x=1")).toBe(false);
    expect(isAccountProxyPath("/api/auth/personal-access-token")).toBe(false);
    expect(isAccountProxyPath("/v1/spacesx")).toBe(false);
    expect(isAccountProxyPath("/v1/account/environments")).toBe(false);
  });
});

describe("isPublicAccountProxyPath", () => {
  test("allows only public Space preview endpoints while signed out", () => {
    expect(isPublicAccountProxyPath("/v1/spaces/invitations/preview")).toBe(true);
    expect(isPublicAccountProxyPath("/v1/spaces/invite-link/preview")).toBe(true);
  });

  test("refuses authenticated Space mutations and non-preview paths", () => {
    expect(isPublicAccountProxyPath("/v1/spaces")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/spaces/invitations/accept")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/spaces/invite-link/join")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/spaces/invite-link/preview/extra")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/spaces/invite-link/preview?token=x")).toBe(false);
  });
});
