import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAccountService } from "@sigo/accounts/server";
import { expect, it } from "vitest";
import { z } from "zod";

import { openDatabase } from "../src/database.ts";
import { createTestAccount, createTestSession } from "./accounts.ts";
import { signEnvRequest } from "./cloud-environment-helpers.ts";
import { createEnvironment, link } from "./environments.ts";
import { created, revokeToken } from "./personal-access-tokens.ts";
import { startService, TEST_AUTH_SECRET } from "./service.ts";

it("authenticates native actor reads and durable requests, and binds approval to the current request", async () => {
  const persistRoot = await mkdtemp(join(tmpdir(), "sigo-agent-access-"));
  const service = await startService({
    persistRoot,
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
    },
  });
  try {
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const legacy = await createTestSession(db, owner.accountId, undefined, false);
    const outsider = await createTestAccount(db);
    const computer = createEnvironment();
    const otherComputer = createEnvironment();
    expect((await link(service, owner, computer)).status).toBe(200);
    expect((await link(service, outsider, otherComputer)).status).toBe(200);

    const base = "/v1/explainers";
    const web = (
      path: string,
      input?: object,
      bearer = owner.sessionToken,
      origin = "https://web.test",
    ) =>
      service.fetch(base + path, {
        method: input ? "POST" : "GET",
        headers: {
          Origin: origin,
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        ...(input && { body: JSON.stringify(input) }),
      });
    const signed = (input: object, environment = computer, signedInput = input) => {
      const path = `${base}/native/${environment.id}`;
      return service.fetch(path, {
        method: "POST",
        headers: {
          Authorization: signEnvRequest(environment, "POST", path, JSON.stringify(signedInput)),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      });
    };
    const draft = {
      title: "Architecture",
      html: "<p>Read the source.</p>",
      sourceNote: "Private note.",
      origin: {
        repository: {
          root: "/private/repo",
          commit: "abc123".padEnd(40, "a"),
          sourceFiles: ["src/one.ts", "src/two.ts"],
        },
      },
    };
    const published = await web("", draft);
    expect(published.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await published.json());
    const actor = { environmentId: computer.id, coreId: "core", address: "shell", agent: "codex" };
    const read = { action: "read", id, actor: { ...actor, kind: "native" } };
    expect((await web(`/native/${computer.id}`, read)).status).toBe(401);
    expect((await signed(read, computer, { ...read, version: 2 })).status).toBe(401);
    expect((await signed(read, otherComputer)).status).toBe(401);
    const inaccessible = await signed(
      { ...read, actor: { ...read.actor, environmentId: otherComputer.id } },
      otherComputer,
    );
    expect(inaccessible.status).toBe(404);
    const delivered = await signed(read);
    expect(delivered.status).toBe(200);
    expect(await delivered.json()).toEqual({
      id,
      title: draft.title,
      html: expect.stringContaining("Read the source."),
      version: 1,
      receiptId: expect.any(String),
      provenance: {
        authorship: "ai",
        changedFiles: null,
        commit: draft.origin.repository.commit,
        guidance: "Check the current code before relying on this Explainer.",
      },
    });
    const comparedAt = Date.now() + 100;
    const comparisonPath = `${base}/${id}/versions/1/source-comparison`;
    const recordComparison = (body: object) =>
      service.fetch(comparisonPath, {
        method: "PUT",
        headers: {
          Origin: "https://web.test",
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    expect(
      (
        await recordComparison({
          baselineCommit: draft.origin.repository.commit,
          branch: "main",
          comparedAt,
          targetCommit: "b".repeat(40),
          total: 2,
          changes: [],
        })
      ).status,
    ).toBe(200);
    expect(await (await signed(read)).json()).toMatchObject({
      version: 1,
      provenance: { authorship: "ai", changedFiles: 0, commit: draft.origin.repository.commit },
    });
    expect(
      (
        await recordComparison({
          baselineCommit: draft.origin.repository.commit,
          branch: "main",
          comparedAt: comparedAt + 100,
          targetCommit: "c".repeat(40),
          total: 2,
          changes: [{ path: "src/one.ts", kind: "modified", newPath: null, added: 3, removed: 1 }],
        })
      ).status,
    ).toBe(200);
    expect(await (await signed(read)).json()).toMatchObject({
      version: 1,
      provenance: { authorship: "ai", changedFiles: 1, commit: draft.origin.repository.commit },
    });
    const pat = await created(service, owner.sessionToken, { name: "Agent", expiresInDays: 7 });
    expect((await web("/search?q=Architecture", undefined, pat.token)).status).toBe(403);
    // Double-space Authorization header must not bypass PAT search denial.
    const doubleSpaceSearch = await service.fetch(`${base}/search?q=Architecture`, {
      headers: {
        Origin: "https://web.test",
        Authorization: `Bearer  ${pat.token}`,
      },
    });
    expect(doubleSpaceSearch.status).toBe(403);
    expect(await (await web("/search?q=Architecture")).json()).toMatchObject({
      hits: [{ id, version: 1 }],
    });
    expect((await web(`/${id}/read-receipts`, undefined, pat.token)).status).toBe(403);
    expect((await web(`/${id}/read-receipts`, undefined, legacy)).status).toBe(403);
    // Direct authenticateAppSession must treat invalid/revoked PATs as unauthenticated (undefined), not throw APIError.
    const revokedPat = await created(service, owner.sessionToken, {
      name: "Revoked",
      expiresInDays: 7,
    });
    expect((await revokeToken(service, owner.sessionToken, revokedPat.id)).status).toBe(200);
    const directAccounts = createAccountService(
      openDatabase(db),
      {
        secret: TEST_AUTH_SECRET,
        serviceOrigin: service.origin.origin,
        webOrigin: service.webOrigin,
        relayOrigin: "https://relay.service.test",
        providers: {},
      },
      {
        blockingWorkspacesBeforeDelete: async () => [],
        beforeDeleteAccount: async () => undefined,
      },
    );
    expect(
      await directAccounts.authenticateAppSession(
        new Request(service.origin, {
          headers: { Authorization: `Bearer sigo_pat_${"0".repeat(36)}` },
        }),
      ),
    ).toBeUndefined();
    expect(
      await directAccounts.authenticateAppSession(
        new Request(service.origin, {
          headers: { Authorization: `Bearer ${revokedPat.token}` },
        }),
      ),
    ).toBeUndefined();
    expect(
      await directAccounts.authenticateAppSession(
        new Request(service.origin, {
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        }),
      ),
    ).toBe(owner.accountId);
    expect(await (await web(`/${id}/read-receipts`)).json()).toMatchObject({
      items: [
        { id, version: 1, actor: read.actor },
        { id, version: 1, actor: read.actor },
        { id, version: 1, actor: read.actor },
      ],
    });

    const reviewPath = `/${id}/public-link`;
    const proof = z.object({ token: z.uuid(), version: z.number() });
    const unaffiliated = proof.parse(
      await (await web(reviewPath, { action: "review", author: false })).json(),
    );
    const first = { action: "public", id, version: 1, requestId: crypto.randomUUID(), actor };
    expect((await signed(first)).status).toBe(200);
    const unbound = await web(reviewPath, { action: "approve", ...unaffiliated });
    expect(unbound.status).toBe(409);
    expect((await web("", { ...draft, id, html: "<p>New draft.</p>" })).status).toBe(201);
    // Publishing v2 must settle the stale pending v1 public request immediately.
    expect(
      (await web(reviewPath, { action: "decline", requestId: first.requestId, version: 1 })).status,
    ).toBe(409);
    expect(await (await signed(read)).json()).toMatchObject({
      version: 2,
      provenance: { authorship: "ai", changedFiles: null, commit: draft.origin.repository.commit },
    });
    const second = { ...first, version: 2, requestId: crypto.randomUUID() };
    expect((await signed(second)).status).toBe(200);
    await service.restart();

    const key = { requestId: second.requestId, version: 2 };
    const review = (request: object, bearer?: string, origin?: string) =>
      web(reviewPath, { action: "review", author: false, request }, bearer, origin);
    expect((await review({ requestId: first.requestId, version: 1 })).status).toBe(409);
    expect((await review(key, legacy, "sigo://")).status).toBe(403);
    expect(await (await review(key, legacy)).json()).toEqual({ code: "APP_SESSION_REQUIRED" });
    expect((await review(key, pat.token)).status).toBe(403);

    const pair = async (issuer: string) => {
      const issued = await service.fetch("/api/auth/add-device-login/issue", {
        method: "POST",
        headers: { Authorization: `Bearer ${issuer}`, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(issued.status).toBe(200);
      const paired = await service.fetch("/api/auth/add-device-login/redeem", {
        method: "POST",
        headers: { Origin: "sigo://", "Content-Type": "application/json" },
        body: JSON.stringify(await issued.json()),
      });
      expect(paired.status).toBe(200);
      const token = paired.headers.get("set-auth-token");
      if (!token) throw new Error("Expected a paired mobile session");
      return token;
    };
    const pairedLegacy = await pair(legacy);
    expect((await review(key, pairedLegacy, "sigo://")).status).toBe(403);
    const pairedApp = await pair(owner.sessionToken);
    const approvedPreview = await review(key, pairedApp, "sigo://");
    expect(approvedPreview.status).toBe(200);
    const approval = {
      action: "approve",
      ...proof.parse(await approvedPreview.json()),
      request: key,
    };
    expect((await web(reviewPath, approval, pat.token)).status).toBe(403);
    expect((await web(reviewPath, approval, legacy)).status).toBe(403);
    expect((await web(reviewPath, approval, pairedApp, "sigo://")).status).toBe(200);
    expect((await web(reviewPath, { action: "decline", ...key })).status).toBe(409);
  } finally {
    await service.dispose();
    await rm(persistRoot, { recursive: true, force: true });
  }
});
