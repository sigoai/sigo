import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
  SourceChangeKind,
  SourceComparisonService,
} from "../../packages/daemon-protocol/src/index.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "./proto-backend/index.ts";
import { withComputers } from "./remote-computer-fixture.ts";

test("publishes a committed source list and compares it through the native secure channel", async () => {
  const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
  test.skip(
    !process.env.SIGO_TEST_HC || !fixtureHost,
    "Requires an isolated real herdr-core and SIGO_TEST_DELIVERY_HOST (the Rust explainer_delivery_fixture example).",
  );
  test.setTimeout(100_000);
  await withComputers(
    async (fixture) => {
      const { service, account, to } = fixture;
      const stateDir = String(to.SIGO_STATE_DIR);
      const repository = join(realpathSync(String(to.HOME)), "explainer-source-fixture");
      mkdirSync(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository, env: to, encoding: "utf8" }).trim();
      const commit = (message: string) => {
        git("add", "-A");
        git(
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.test",
          "commit",
          "-qm",
          message,
        );
        return git("rev-parse", "HEAD");
      };
      git("init", "-q", "-b", "main");
      git("config", "--local", "sigo.defaultBranch", "main");
      const first = "source [one].ts";
      const second = "source two.ts";
      writeFileSync(join(repository, first), "export const source = 'baseline';\n");
      writeFileSync(join(repository, second), "export const other = 'stable';\n");
      const baseline = commit("baseline");
      writeFileSync(join(repository, first), "export const source = 'target';\n");
      const target = commit("default branch change");

      const bearer = fixture.clientEnv(to).SIGO_TOKEN;
      if (!bearer) throw new Error("Fixture Account token missing");
      await fixture.restartDestination(
        to,
        fixtureHost,
        JSON.stringify({ service: service.origin.origin, account: account.accountId, bearer }) +
          "\n",
      );
      const draft = join(repository, "draft.html");
      writeFileSync(draft, "<h1>Explainer sources</h1>");
      const native = (files: string[]) =>
        spawnSync(
          compiledSigo(),
          [
            "--json",
            "explainer",
            "publish",
            draft,
            "--source-note",
            "Git source fixture.",
            "--source-commit",
            baseline,
            ...files.flatMap((path) => ["--source-file", path]),
          ],
          { cwd: repository, env: to, encoding: "utf8" },
        );

      const untracked = native(["draft.html"]);
      expect(untracked.status).toBe(2);
      expect(JSON.parse(untracked.stdout)).toMatchObject({
        type: "error",
        error: { code: "usage" },
      });
      const pending = native([first, second]);
      expect(pending.status, pending.stderr).toBe(0);
      expect(JSON.parse(pending.stdout)).toMatchObject({ status: "waiting_for_owner" });

      const local = await fixture.destinationOrigin();
      const cookie = await redeemProtoLocalOwnerCookie(stateDir, local);
      const owner = await connectProtoLoopbackDaemon(local, cookie);
      try {
        const publication = ExplainerPublicationService.method;
        const consent = (await owner.rpc.unary(publication.getPublicationConsent, {})).pending;
        if (!consent) throw new Error("Fixture publication consent missing");
        await owner.rpc.unary(publication.decidePublicationConsent, {
          id: consent.id,
          choice: DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO,
        });

        const headers = { Authorization: `Bearer ${account.sessionToken}` };
        const listing = z.object({
          items: z.array(z.object({ id: z.uuid(), version: z.number() })),
        });
        const list = async () =>
          listing.parse(await (await service.fetch("/v1/explainers", { headers })).json()).items;
        await expect.poll(async () => (await list()).length, { timeout: 25_000 }).toBe(1);
        const [item] = await list();
        if (!item) throw new Error("Fixture publication missing");
        const version = await service.fetch(`/v1/explainers/${item.id}/versions/${item.version}`, {
          headers,
        });
        const origin = z
          .object({
            origin: z.object({
              repository: z.object({
                root: z.string(),
                commit: z.string(),
                sourceFiles: z.array(z.string()),
              }),
            }),
          })
          .parse(await version.json()).origin.repository;
        expect(origin).toEqual({
          root: repository,
          commit: baseline,
          sourceFiles: [first, second],
        });

        const source = SourceComparisonService.method;
        const compare = await owner.rpc.unary(source.compareSources, {
          origin,
          operationId: crypto.randomUUID(),
        });
        expect(compare).toMatchObject({
          targetCommit: target,
          branch: "main",
          total: 2,
          changes: [{ path: first, kind: SourceChangeKind.MODIFIED, added: 1, removed: 1 }],
        });
        writeFileSync(join(repository, first), "export const source = 'later';\n");
        commit("default branch moves");
        const diff = await owner.rpc.unary(source.readSourceDiff, {
          origin,
          targetCommit: target,
          path: first,
          operationId: crypto.randomUUID(),
        });
        const lines = diff.hunks.flatMap(({ lines }) => lines.map(({ text }) => text));
        expect(lines).toContain("export const source = 'target';");
        expect(lines).not.toContain("export const source = 'later';");
      } finally {
        owner.close();
      }
    },
    { bindings: { SIGO_EXPLAINERS_ENABLED: "true" }, destinationRequiresApproval: false },
  );
});
