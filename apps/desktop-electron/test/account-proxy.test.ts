import { describe, expect, test } from "vitest";

import {
  isAccountProxyPath,
  isExplainerFollowUpProxyPath,
  isExplainerProxyPath,
  isPublicAccountProxyPath,
} from "../src/account-proxy.ts";

// Paths the renderer may send through the main-process Account proxy (ADR-0014): the Account bearer never reaches the
// renderer, so the proxy only forwards the routes the workbench needs.

describe("isAccountProxyPath", () => {
  test("allows Cloud, Environment, webhook, and Workspace routes", () => {
    expect(isAccountProxyPath("/v1/cloud/environments")).toBe(true);
    expect(isAccountProxyPath("/v1/environments/abc/snapshot")).toBe(true);
    expect(isAccountProxyPath("/v1/webhooks/routes/x")).toBe(true);
    expect(isAccountProxyPath("/v1/workspaces")).toBe(true);
    expect(isAccountProxyPath("/v1/workspaces/s1/members")).toBe(true);
    expect(isAccountProxyPath("/v1/workspaces/inbox")).toBe(true);
    expect(isAccountProxyPath("/v1/workspaces/inbox/notifications/n1/read")).toBe(true);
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
    expect(isAccountProxyPath("/v1/workspacesx")).toBe(false);
    expect(isAccountProxyPath("/v1/account/environments")).toBe(false);
  });
});

describe("isPublicAccountProxyPath", () => {
  test("allows only public Workspace preview endpoints while signed out", () => {
    expect(isPublicAccountProxyPath("/v1/workspaces/invitations/preview")).toBe(true);
    expect(isPublicAccountProxyPath("/v1/workspaces/invite-link/preview")).toBe(true);
  });

  test("refuses authenticated Workspace mutations and non-preview paths", () => {
    expect(isPublicAccountProxyPath("/v1/workspaces")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/workspaces/invitations/accept")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/workspaces/invite-link/join")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/workspaces/invite-link/preview/extra")).toBe(false);
    expect(isPublicAccountProxyPath("/v1/workspaces/invite-link/preview?token=x")).toBe(false);
  });
});

test("allows only the reader's exact follow-up routes and methods", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const followUp = "00000000-0000-4000-8000-000000000002";
  const path = `/v1/explainers/${id}/follow-ups`;
  expect(isExplainerFollowUpProxyPath("GET", path)).toBe(true);
  expect(isExplainerFollowUpProxyPath("POST", path)).toBe(true);
  expect(isExplainerFollowUpProxyPath("POST", `${path}/${followUp}/retarget`)).toBe(true);
  expect(isExplainerFollowUpProxyPath("POST", `${path}/${followUp}/withdraw`)).toBe(true);
  expect(isExplainerFollowUpProxyPath("GET", `${path}/${followUp}/withdraw`)).toBe(false);
  expect(isExplainerFollowUpProxyPath("DELETE", path)).toBe(false);
  expect(isExplainerFollowUpProxyPath("POST", `${path}?q=other`)).toBe(false);
  expect(isExplainerFollowUpProxyPath("POST", `/v1/explainers/${id}/versions/1`)).toBe(false);
  expect(isExplainerFollowUpProxyPath("POST", "/v1/explainers")).toBe(false);
});

test("proxies authenticated read-only Explainer mention lookups", () => {
  const path = "/v1/explainers/mentions/payments";
  const id = "01941234-5678-7abc-8def-0123456789ab";
  expect(isExplainerProxyPath(path, "GET")).toBe(true);
  expect(isExplainerProxyPath(`${path}/${id}`, "GET")).toBe(true);
  expect(isExplainerProxyPath(path, "POST")).toBe(false);
  expect(isExplainerProxyPath(`${path}/${id}/thumbnail`, "GET")).toBe(false);
  expect(isPublicAccountProxyPath(path)).toBe(false);
});

test("allows owner comparison writes and selected Workspace version count reads", () => {
  const id = "01941234-5678-7abc-8def-0123456789ab";
  const owner = `/v1/explainers/${id}/versions/2/source-comparison`;
  const shared = `/v1/explainers/shared/workspace/${id}?version=2&sourceComparison=1`;
  expect(isExplainerProxyPath(owner, "GET")).toBe(true);
  expect(isExplainerProxyPath(owner, "PUT")).toBe(true);
  expect(isExplainerProxyPath(owner, "POST")).toBe(false);
  expect(isExplainerProxyPath(`${owner}/diff`, "GET")).toBe(false);
  expect(isExplainerProxyPath(shared, "GET")).toBe(true);
  expect(isExplainerProxyPath(shared, "PUT")).toBe(false);
  expect(isExplainerProxyPath(shared.replace("version=2&", ""), "GET")).toBe(false);
});

test("allows retained Workspace copy reads with known, copy, and project query", () => {
  const workspace = "01941234-5678-7abc-8def-0123456789ab";
  const entry = "01941234-5678-7abc-8def-0123456789ac";
  const project = "01941234-5678-7abc-8def-0123456789ad";
  const base = `/v1/explainers/shared/${workspace}/${entry}`;
  expect(isExplainerProxyPath(`${base}?known=2&copy=1&project=${project}`, "GET")).toBe(true);
  expect(isExplainerProxyPath(`${base}?known=2&copy=1&project=`, "GET")).toBe(true);
  expect(isExplainerProxyPath(`${base}?known=2&copy=1`, "GET")).toBe(false);
  expect(isExplainerProxyPath(`${base}?known=0&copy=1&project=`, "GET")).toBe(false);
});
