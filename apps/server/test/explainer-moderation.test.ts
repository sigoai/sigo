import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { created } from "./personal-access-tokens.ts";
import { startService, TEST_AUTH_SECRET, type TestService } from "./service.ts";

const origin = "https://pages.sigo.sh";
const base = "/v1/explainers";
let service: TestService | undefined;
let persistRoot: string | undefined;

afterEach(async () => {
  await service?.dispose();
  service = undefined;
  if (persistRoot) rmSync(persistRoot, { recursive: true, force: true });
  persistRoot = undefined;
});

async function fixture(bindings: Record<string, string> = {}) {
  const running = await startService({
    ...(persistRoot && { persistRoot }),
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: origin,
      ...bindings,
    },
  });
  service = running;
  const owner = await createTestAccount(await running.d1());
  const post = (path: string, input: unknown) =>
    running.fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        Origin: "https://web.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
  const input = { title: "Version one", html: "<p>First projection</p>", sourceNote: "Source." };
  const { id } = z.object({ id: z.uuid() }).parse(await (await post("", input)).json());
  const link = `/${id}/public-link`;
  async function approve() {
    const review = z
      .object({ token: z.uuid(), version: z.number() })
      .parse(await (await post(link, { action: "review", author: false })).json());
    return z
      .object({ slug: z.uuid() })
      .parse(await (await post(link, { action: "approve", ...review })).json());
  }
  const { slug } = await approve();
  const worker = {
    async fetch(
      ...args: Parameters<Awaited<ReturnType<typeof running.miniflare.getWorker>>["fetch"]>
    ) {
      return (await running.miniflare.getWorker("sigo-explainer-public")).fetch(...args);
    },
  };
  const url = `${origin}/e/${slug}`;
  const form = async () => {
    const page = await worker.fetch(url);
    const href = /href="([^"]+)"[^>]*>Report<\/a>/.exec(await page.text())?.[1];
    expect(href).toBeTruthy();
    const report = await worker.fetch(new URL(href!, url));
    return /name="projection" value="([^"]+)"/.exec(await report.text())?.[1];
  };
  const send = (projection: string, details = "") =>
    worker.fetch(url, {
      method: "POST",
      headers: {
        Origin: origin,
        "CF-Connecting-IP": "192.0.2.10",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ projection, reason: "privacy", details }).toString(),
    });
  return { running, owner, post, input, id, link, approve, worker, url, form, send };
}

it("takes an anonymous report only for the version displayed and limits repeated submissions", async () => {
  const { form, post, input, id, approve, send } = await fixture();
  const first = await form();
  expect(first).toBeTruthy();
  expect((await post("", { ...input, id, title: "Version two" })).status).toBe(201);
  await approve();
  expect((await send(first!)).status).toBe(409);
  const second = await form();
  expect(second).not.toBe(first);
  expect((await send(second!, "x".repeat(1001))).status).toBe(400);
  for (let count = 0; count < 3; count++) {
    const receipt = await send(second!);
    expect(receipt.status).toBe(200);
    expect(await receipt.text()).toContain("Thank you. We will look at it.");
  }
  expect((await send(second!)).status).toBe(429);
});

const queue = "/v1/operator/explainer-reports";

it("reviews the reported public version, records the operator, and sends only one takedown notice", async () => {
  persistRoot = mkdtempSync(join(tmpdir(), "sigo-explainer-moderation-"));
  const operatorId = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const { running, owner, post, input, id, link, approve, worker, url, form, send } = await fixture(
    {
      SIGO_EXPLAINER_MODERATION_CREDENTIAL: JSON.stringify({
        operatorId,
        secret,
        expiresAt: Date.now() + 60_000,
      }),
    },
  );
  const operator = await createTestAccount(await running.d1(), { accountId: operatorId });
  const pat = await created(running, operator.sessionToken, { name: "Agent", expiresInDays: 7 });
  const ops = (
    path = "",
    method = "GET",
    token = operator.sessionToken,
    credential = secret,
    body?: string,
  ) =>
    running.fetch(queue + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Sigo-Moderation-Credential": credential,
        "Content-Type": "application/json",
      },
      ...(body && { body }),
    });
  expect((await ops("", "GET", owner.sessionToken)).status).toBe(403);
  expect((await ops("", "GET", operator.sessionToken, "")).status).toBe(403);
  expect((await ops("", "GET", operator.sessionToken, "incorrect")).status).toBe(403);
  expect((await ops("", "GET", pat.token)).status).toBe(401);
  const signature = createHmac("sha256", TEST_AUTH_SECRET)
    .update(operator.sessionToken)
    .digest("base64");
  const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${operator.sessionToken}.${signature}`)}`;
  const invalidBearer = await running.fetch(queue, {
    headers: {
      Authorization: "Bearer invalid.invalid",
      Cookie: cookie,
      "X-Sigo-Moderation-Credential": secret,
    },
  });
  expect(invalidBearer.status).toBe(401);

  const projection = await form();
  expect((await send(projection!, "Dismiss this report")).status).toBe(200);
  expect((await send(projection!, "Review this report")).status).toBe(200);
  const reports = z
    .array(z.object({ id: z.uuid(), details: z.string(), version: z.number() }))
    .parse(await (await ops()).json());
  const dismissed = reports.find((report) => report.details === "Dismiss this report")!;
  const takenDown = reports.find((report) => report.details === "Review this report")!;
  expect(takenDown.version).toBe(1);
  const decision = (reportId: string, action: string) =>
    ops(`/${reportId}`, "POST", operator.sessionToken, secret, JSON.stringify({ action }));
  expect((await decision(dismissed.id, "dismiss")).status).toBe(200);
  expect((await worker.fetch(url)).status).toBe(200);

  expect(
    (await post("", { ...input, id, title: "Version two", html: "<p>Second projection</p>" }))
      .status,
  ).toBe(201);
  const update = await approve();
  const reset = z
    .object({ slug: z.uuid() })
    .parse(await (await post(link, { action: "reset", slug: update.slug, version: 2 })).json());
  const resetUrl = `${origin}/e/${reset.slug}`;
  const heldReview = z
    .object({ token: z.uuid(), version: z.number() })
    .parse(await (await post(link, { action: "review", author: false })).json());
  const evidence = await ops(`/${takenDown.id}/evidence`);
  expect(evidence.status).toBe(200);
  expect(evidence.headers.get("Content-Disposition")).toContain("attachment");
  const evidenceBody = await evidence.text();
  expect(evidenceBody).toContain("First projection");
  expect(evidenceBody).not.toContain("Second projection");

  await running.reconfigure({ explainerPublicContentUnavailable: true });
  expect((await decision(takenDown.id, "take_down")).status).toBe(503);
  expect((await post(link, { action: "approve", ...heldReview })).status).toBe(409);
  expect((await worker.fetch(resetUrl)).status).toBe(200);
  await running.reconfigure({});
  const restarted = await running.miniflare.getWorker();
  await restarted.scheduled({ cron: "*/5 * * * *" });

  for (let repeat = 0; repeat < 2; repeat++) {
    const result = await decision(takenDown.id, "take_down");
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      decision: "take_down",
      operatorId,
      completedAt: expect.any(Number),
    });
  }
  expect((await decision(takenDown.id, "dismiss")).status).toBe(409);
  for (const address of [url, resetUrl, `${resetUrl}/content/2`, `${resetUrl}/thumbnail/2`]) {
    const get = await worker.fetch(address);
    expect(get.status).toBe(404);
    expect(get.headers.get("Cache-Control")).toBe("no-store");
    const body = await get.text();
    expect(body).not.toMatch(/Version (one|two)|First projection|Second projection/i);
    expect((await worker.fetch(address, { method: "HEAD" })).status).toBe(404);
  }
  expect(await (await worker.fetch(resetUrl)).text()).toContain("This page was removed");
  expect((await post(link, { action: "approve", ...heldReview })).status).toBe(409);
  expect((await post(link, { action: "review", author: false })).status).toBe(409);

  const ownerGet = (path: string) =>
    running.fetch(path, {
      headers: { Authorization: `Bearer ${owner.sessionToken}`, Origin: "https://web.test" },
    });
  expect(await (await ownerGet(`${base}${link}`)).json()).toMatchObject({
    link: null,
    removedAt: expect.any(Number),
  });
  expect((await ownerGet(`${base}/${id}/versions/2`)).status).toBe(200);
  const inbox = await ownerGet("/v1/workspaces/inbox");
  expect(await inbox.json()).toMatchObject({
    notifications: [{ kind: "explainer_public_removed", explainerId: id }],
  });
});

it.each([null, -60_000])(
  "fails closed when an operator credential is absent or expired (%s)",
  async (offset) => {
    const operatorId = crypto.randomUUID();
    const secret = crypto.randomUUID();
    service = await startService({
      ...(offset !== null && {
        bindings: {
          SIGO_EXPLAINER_MODERATION_CREDENTIAL: JSON.stringify({
            operatorId,
            secret,
            expiresAt: Date.now() + offset,
          }),
        },
      }),
    });
    const operator = await createTestAccount(await service.d1(), { accountId: operatorId });
    const response = await service.fetch(queue, {
      headers: {
        Authorization: `Bearer ${operator.sessionToken}`,
        "X-Sigo-Moderation-Credential": secret,
      },
    });
    expect(response.status).toBe(403);
  },
);

it("keeps interrupted intake out of the queue and purges its evidence after the retry window", async () => {
  const operatorId = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const { running, worker, url, form, send } = await fixture({
    SIGO_EXPLAINER_MODERATION_CREDENTIAL: JSON.stringify({
      operatorId,
      secret,
      expiresAt: Date.now() + 60_000,
    }),
  });
  const db = await running.d1();
  const operator = await createTestAccount(db, { accountId: operatorId });
  const evidence = await running.miniflare.getR2Bucket("EXPLAINER_CONTENT");
  const queueResponse = () =>
    running.fetch(queue, {
      headers: {
        Authorization: `Bearer ${operator.sessionToken}`,
        "X-Sigo-Moderation-Credential": secret,
      },
    });
  await db
    .prepare(
      `CREATE TRIGGER reject_report_finalization BEFORE UPDATE OF intake_completed_at ON explainer_reports
     WHEN NEW.intake_completed_at > 0 BEGIN SELECT RAISE(ABORT, 'Fixture outage'); END`,
    )
    .run();
  const projection = await form();
  expect((await send(projection!)).status).toBe(503);
  expect((await evidence.list({ prefix: "moderation-evidence/" })).objects).toHaveLength(1);
  expect(await (await queueResponse()).json()).toEqual([]);

  await db.prepare("UPDATE explainer_reports SET created_at = 1").run();
  const api = await running.miniflare.getWorker();
  expect((await api.scheduled({ cron: "*/5 * * * *" })).outcome).toBe("ok");
  expect((await evidence.list({ prefix: "moderation-evidence/" })).objects).toHaveLength(0);
  expect((await worker.fetch(url)).status).toBe(200);
});

it("continues scheduled removals past a full batch that fails to finalize", async () => {
  const operatorId = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const { running, owner, worker, url, form, send } = await fixture({
    SIGO_EXPLAINER_MODERATION_CREDENTIAL: JSON.stringify({
      operatorId,
      secret,
      expiresAt: Date.now() + 60_000,
    }),
  });
  const db = await running.d1();
  const operator = await createTestAccount(db, { accountId: operatorId });
  expect((await send((await form())!)).status).toBe(200);
  const queueResponse = () =>
    running.fetch(queue, {
      headers: {
        Authorization: `Bearer ${operator.sessionToken}`,
        "X-Sigo-Moderation-Credential": secret,
      },
    });
  const [reported] = z
    .tuple([z.object({ id: z.uuid() })])
    .parse(await (await queueResponse()).json());
  const fakeExplainer = crypto.randomUUID();
  const fakeSlug = crypto.randomUUID();
  for (let batch = 0; batch < 4; batch += 1) {
    await db.batch(
      Array.from({ length: 25 }, () =>
        db
          .prepare(
            `INSERT INTO explainer_reports
           (id, owner_id, explainer_id, slug, version, reason, details, created_at,
            intake_completed_at, operator_id, decision, decided_at)
         VALUES (?, ?, ?, ?, 1, 'privacy', '', 1, 1, ?, 'take_down', 1)`,
          )
          .bind(crypto.randomUUID(), owner.accountId, fakeExplainer, fakeSlug, operatorId),
      ),
    );
  }
  await db
    .prepare(
      `CREATE TRIGGER reject_old_moderation_finalization
       BEFORE UPDATE OF completed_at ON explainer_reports
       WHEN OLD.created_at = 1 BEGIN SELECT RAISE(ABORT, 'Fixture outage'); END`,
    )
    .run();
  await db
    .prepare(
      "UPDATE explainer_reports SET decision = 'take_down', operator_id = ?, decided_at = ? WHERE id = ?",
    )
    .bind(operatorId, Date.now(), reported.id)
    .run();

  const api = await running.miniflare.getWorker();
  await api.scheduled({ cron: "*/5 * * * *" });
  expect((await worker.fetch(url)).status).toBe(200);
  await api.scheduled({ cron: "*/5 * * * *" });
  expect((await worker.fetch(url)).status).toBe(404);
});
