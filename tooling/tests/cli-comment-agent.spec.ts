import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { commentThreadViewSchema, commentSchema } from "../../contexts/comments/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { createPaneRunner } from "./agent-pane-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test("a comment posted from a coding agent's terminal names the agent, and a person's does not", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated herdr-core.");
  if (!hc) return;
  test.setTimeout(75_000);
  const root = mkdtempSync("/tmp/sigo-comment-agent-");
  const home = join(root, "computer");
  const stateDirectory = join(home, "state");
  mkdirSync(home, { mode: 0o700 });
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const account = await createTestAccount(await service.d1(), { name: "Leen" });
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const post = async (path: string, body: object) => {
      const response = await service.fetch(path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    await post("/v1/workspaces", {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-1",
    });
    const { token } = createdPersonalAccessTokenSchema.parse(
      await post("/api/auth/personal-access-token/create", { name: "Comments", expiresInDays: 30 }),
    );

    core = await startCore(join(root, "core"), "comment-agent");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: stateDirectory,
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const sigo = (...args: string[]) => {
      const result = runSigoCapture(env, args);
      expect(result.code, result.output).toBe(0);
      return result.stdout;
    };
    sigo("workspace", "use", "PAY", "--json");
    sigo("task", "create", "Pay suppliers", "--json");

    const inPane = createPaneRunner({ hc, root, env, stateDirectory });
    const comment = (text: string) => [
      `SIGO_SERVICE_ORIGIN=${service.origin.origin}`,
      `SIGO_TOKEN=${token}`,
      compiledSigo(),
      "task",
      "comment",
      "PAY-1",
      text,
      "--json",
    ];
    for (const [mode, text] of [
      ["agent", "Written by an agent"],
      ["shell", "Written by a person"],
    ] as const) {
      const posted = await inPane(mode, "", comment(text));
      expect(posted.code, posted.stderr + posted.stdout).toBe(0);
    }

    // CLI JSON keeps taskId even when the sync contract uses a subject.
    const cliComment = z.object({
      ...commentSchema.shape,
      subject: z.never().optional(),
      taskId: z.string(),
    });
    const cliThread = commentThreadViewSchema
      .omit({ subject: true })
      .extend({ taskId: z.string(), comments: z.array(cliComment) });
    const { commentThreads } = z
      .object({ commentThreads: z.array(cliThread) })
      .parse(JSON.parse(sigo("task", "view", "PAY-1", "--json")));
    expect(
      commentThreads.flatMap(({ comments }) =>
        comments.map(({ body, authorName, via }) => ({ body, authorName, via })),
      ),
    ).toEqual([
      { body: "Written by an agent", authorName: "Leen", via: "Claude Code" },
      { body: "Written by a person", authorName: "Leen", via: null },
    ]);
    expect(sigo("task", "view", "PAY-1")).toContain("Leen via Claude Code");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => service.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
