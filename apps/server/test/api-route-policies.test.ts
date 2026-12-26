import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ACCOUNT_JWT_ALLOWED_AUTH_PATHS,
  PERSONAL_ACCESS_TOKEN_ALLOWED_AUTH_PATHS,
  type AccountCredentialClass,
  type AccountCredentialPolicy,
} from "@sigo/accounts/server";
import { describe, test } from "vitest";

import { API_ROUTE_POLICIES } from "../src/api-route-policies.ts";

const VALID_CLASSES = new Set<AccountCredentialClass>([
  "session",
  "personal_access_token",
  "account_jwt",
  "personal_access_token_jwt",
]);
const VALID_NON_ACCOUNT = new Set([
  "environment_signature",
  "environment_certificate",
  "installation_key",
  "push_credential",
  "webhook_token",
]);

function assertValidPolicy(policy: AccountCredentialPolicy | undefined, label: string): void {
  assert.ok(policy && typeof policy === "object", `${label} is missing a credential policy`);
  switch (policy.kind) {
    case "public":
      return;
    case "non_account":
      assert.ok(
        VALID_NON_ACCOUNT.has(policy.mechanism),
        `${label} has invalid non-account mechanism: ${policy.mechanism}`,
      );
      return;
    case "account":
    case "dual": {
      assert.ok(Array.isArray(policy.allow) && policy.allow.length > 0, `${label} has empty allow`);
      const seen = new Set<string>();
      for (const cls of policy.allow) {
        assert.ok(VALID_CLASSES.has(cls), `${label} has unknown credential class: ${String(cls)}`);
        assert.ok(!seen.has(cls), `${label} duplicates credential class: ${cls}`);
        seen.add(cls);
      }
      if (policy.kind === "account" && policy.appSessionOnly) {
        // No personal access token, nor a JWT it minted, can prove an app session.
        assert.ok(
          policy.allow.every((cls) => cls === "session" || cls === "account_jwt"),
          `${label} with appSessionOnly must only allow a session or an Account JWT`,
        );
      }
      return;
    }
    case "sub_router": {
      const entries = Object.entries(policy.routes);
      assert.ok(entries.length > 0, `${label} sub_router must declare its sub-route policies`);
      for (const [subPath, subPolicy] of entries) {
        assertValidPolicy(subPolicy, `${label} -> ${subPath}`);
      }
      return;
    }
  }
}

const testDir = dirname(fileURLToPath(import.meta.url));
const serverSrcDir = resolve(testDir, "../src");

describe("API_ROUTE_POLICIES declarations and dispatch table guardrails", () => {
  test("every declared route has a non-empty pattern and valid credential policy", () => {
    const entries = Object.entries(API_ROUTE_POLICIES);
    assert.ok(entries.length >= 25, `expected full API route table, got ${entries.length}`);
    for (const [id, entry] of entries) {
      assert.ok(entry.pattern.trim().length > 0, `${id} pattern must be non-empty`);
      assertValidPolicy(entry.policy, id);
    }
  });

  test("api.ts and api-dispatch.ts dispatch exclusively through declared API_ROUTE_POLICIES (fails on undeclared routes)", () => {
    const apiSource = readFileSync(resolve(serverSrcDir, "api.ts"), "utf8");
    const dispatchSource = readFileSync(resolve(serverSrcDir, "api-dispatch.ts"), "utf8");

    // Extract every dispatched route id from statelessRoute/accountRoute/serviceRoute calls in api-dispatch.ts.
    const routeCallPattern = /\b(?:statelessRoute|accountRoute|serviceRoute)\(\s*"([^"]+)"/g;
    const dispatchedIds: string[] = [];
    for (const match of dispatchSource.matchAll(routeCallPattern)) {
      const id = match[1];
      if (id) dispatchedIds.push(id);
    }
    assert.ok(dispatchedIds.length > 0, "expected route entries in api-dispatch.ts");

    const uniqueDispatched = new Set(dispatchedIds);
    assert.equal(
      uniqueDispatched.size,
      dispatchedIds.length,
      `duplicate route id in api-dispatch.ts table: ${dispatchedIds.join(", ")}`,
    );

    const declaredIds = new Set(Object.keys(API_ROUTE_POLICIES));
    const undeclared = [...uniqueDispatched].filter((id) => !declaredIds.has(id));
    const unused = [...declaredIds].filter((id) => !uniqueDispatched.has(id));
    assert.deepEqual(
      undeclared,
      [],
      `undeclared routes in api-dispatch.ts: ${undeclared.join(", ")}`,
    );
    assert.deepEqual(
      unused,
      [],
      `declared policies not dispatched in api-dispatch.ts: ${unused.join(", ")}`,
    );

    // Verify api.ts itself contains no ad-hoc pathname matching outside the dispatch tables.
    assert.doesNotMatch(apiSource, /url\.pathname/);
    assert.doesNotMatch(apiSource, /accounts\.handle\s*\(/);
  });

  test("only one account authentication entry exists (no authenticateAccountSyncToken split)", () => {
    const syncAuthSource = readFileSync(resolve(serverSrcDir, "account-sync-auth.ts"), "utf8");
    assert.doesNotMatch(syncAuthSource, /authenticateAccountSyncToken/);
    assert.doesNotMatch(syncAuthSource, /verifyAccountToken/);
  });

  test("sensitive routes exclude account_jwt while account-scoped Web surface routes include it", () => {
    const allows = (
      policy: AccountCredentialPolicy | undefined,
    ): readonly AccountCredentialClass[] => {
      assert.ok(policy && (policy.kind === "account" || policy.kind === "dual"));
      return policy.allow;
    };

    // Sensitive / trust-changing routes must NOT allow account_jwt.
    assert.ok(!allows(API_ROUTE_POLICIES.bootstrap_grant.policy).includes("account_jwt"));
    assert.ok(allows(API_ROUTE_POLICIES.bootstrap_grant.policy).includes("personal_access_token"));
    assert.ok(!allows(API_ROUTE_POLICIES.explainer_moderation.policy).includes("account_jwt"));
    assert.ok(!allows(API_ROUTE_POLICIES.cloud_plan.policy).includes("account_jwt"));
    assert.ok(!allows(API_ROUTE_POLICIES.email_test.policy).includes("account_jwt"));
    assert.ok(
      !allows(API_ROUTE_POLICIES.live_activity_installations.policy).includes("account_jwt"),
    );
    assert.ok(!allows(API_ROUTE_POLICIES.account_push_devices.policy).includes("account_jwt"));

    // Account environments sub-router: POST rejects account_jwt, GET/PATCH/DELETE allow it.
    const envPolicy = API_ROUTE_POLICIES.account_environments.policy;
    assert.equal(envPolicy.kind, "sub_router");
    assert.ok(!allows(envPolicy.routes["POST /v1/account/environments"]).includes("account_jwt"));
    assert.ok(
      allows(envPolicy.routes["POST /v1/account/environments"]).includes("personal_access_token"),
    );
    assert.ok(allows(envPolicy.routes["GET /v1/account/environments"]).includes("account_jwt"));
    assert.ok(
      allows(envPolicy.routes["PATCH /v1/account/environments/:id"]).includes("account_jwt"),
    );
    assert.ok(
      allows(envPolicy.routes["DELETE /v1/account/environments/:id"]).includes("account_jwt"),
    );

    // Explainers sub-router: read-receipts stays appSessionOnly; public-link approval accepts an app session or the account_jwt it minted for Desktop (DP-131, ADR-0087 §5, SIGO-1313).
    const explainersPolicy = API_ROUTE_POLICIES.explainers.policy;
    assert.equal(explainersPolicy.kind, "sub_router");
    const receipts = explainersPolicy.routes["GET /v1/explainers/:id/read-receipts"];
    assert.equal(receipts?.kind, "account");
    assert.equal(receipts.appSessionOnly, true);
    assert.ok(!allows(receipts).includes("account_jwt"));
    const publicApprove =
      explainersPolicy.routes["POST /v1/explainers/:id/public-link (review|approve|decline)"];
    assert.equal(publicApprove?.kind, "account");
    assert.equal(publicApprove.appSessionOnly, true);
    assert.ok(allows(publicApprove).includes("session"));
    assert.ok(allows(publicApprove).includes("account_jwt"));
    assert.ok(!allows(publicApprove).includes("personal_access_token"));

    // Account-scoped Web surface routes include account_jwt.
    for (const key of [
      "workspaces",
      "cloud_usage",
      "cloud_environments_create",
      "cloud_migrations",
      "webhook_route_action",
      "webhook_routes_register",
    ] as const) {
      assert.ok(
        allows(API_ROUTE_POLICIES[key].policy).includes("account_jwt"),
        `${key} should allow account_jwt`,
      );
    }

    // /api/auth/* allowlists reflect the inverse PAT vs Account JWT split.
    assert.deepEqual([...ACCOUNT_JWT_ALLOWED_AUTH_PATHS].sort(), [
      "/get-session",
      "/personal-access-token/list",
      "/personal-access-token/revoke",
    ]);
    assert.deepEqual([...PERSONAL_ACCESS_TOKEN_ALLOWED_AUTH_PATHS].sort(), [
      "/get-session",
      "/token",
    ]);
  });
});
