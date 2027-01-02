import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  CREATE_TASK_LABEL_MUTATION,
  CREATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

const postedSchema = z.object({ comment: z.object({ body: z.string() }) });

// What an agent needs to report on a Task without a Host daemon (ADR-0132).

test("the CLI names labels in JSON, and comments from a file, from stdin, and with files", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-files-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  try {
    const mei = await createTestAccount(await service.d1(), { name: "Mei Chen" });
    const headers = {
      Authorization: `Bearer ${mei.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    const { id } = workspaceSchema.parse(await created.json());
    const client = createWorkspaceHttpClient({
      workspaceId: id,
      serviceOrigin: service.origin.origin,
      getToken: () => mei.sessionToken,
    });
    for (const [type, payload] of [
      [CREATE_TASK_LABEL_MUTATION, { id: "bug", name: "Bug" }],
      [CREATE_TASK_MUTATION, { id: "click", title: "Fix Safari pay click", labelIds: ["bug"] }],
    ] as const)
      await client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Files", expiresInDays: 30 }),
    });
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "unused-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: id,
    };
    const labels = [{ id: "bug", name: "Bug" }];
    const listed = runSigoCapture(env, ["task", "list", "--json"]);
    expect(JSON.parse(listed.stdout), listed.output).toMatchObject({
      tasks: [{ identifier: "PAY-1", labelIds: ["bug"], labels }],
    });
    const comment = (args: readonly string[], input?: string) =>
      runSigoCapture(env, ["task", "comment", "PAY-1", ...args, "--json"], input);
    const bodyOf = (run: ReturnType<typeof comment>) => {
      expect(run.code, run.output).toBe(0);
      return postedSchema.parse(JSON.parse(run.stdout)).comment.body;
    };

    const notes = join(root, "notes.md");
    writeFileSync(notes, "## Result\n\n- 图 works\n");
    expect(bodyOf(comment(["--body-file", notes]))).toBe("## Result\n\n- 图 works");
    expect(bodyOf(comment(["--body-file", "-"], "From stdin\n"))).toBe("From stdin");

    const trace = join(root, "web [trace].log");
    writeFileSync(trace, "trace");
    const shot = join(root, "shot.png");
    writeFileSync(shot, Buffer.from("89504e470d0a1a0a", "hex"));
    const body = bodyOf(comment(["See both", "--attach", trace, "--attach", shot]));
    const path = `/v1/workspaces/${id}/attachments/`;
    const [text, log = "", picture = "", ...rest] = body.split("\n\n");
    expect([text, rest]).toEqual(["See both", []]);
    expect(log).toMatch(
      new RegExp(String.raw`^\[web \\\[trace\\\]\.log\]\(${path}[\w-]+ "5 B"\)$`),
    );
    expect(picture).toMatch(new RegExp(String.raw`^!\[shot\.png\]\(${path}[\w-]+\)$`));
    const url = /\((\/v1\S+) /.exec(log)?.[1] ?? "";
    expect(await (await service.fetch(url, { headers })).text()).toBe("trace");

    const refused = comment(["Never posted", "--attach", trace, "--attach", join(root, "missing")]);
    expect(refused.code, refused.output).toBe(2);
    expect(refused.output).toContain("could not be read");
    for (const args of [[], ["text", "--body-file", notes]])
      expect(comment(args).code, args.join(" ")).toBe(2);

    const viewed = runSigoCapture(env, ["task", "view", "PAY-1", "--json"]);
    expect(JSON.parse(viewed.stdout)).toMatchObject({ task: { labels } });
    expect(viewed.stdout).not.toContain("Never posted");
  } finally {
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
