import { expect, test } from "@playwright/test";
import { z } from "zod";

import { withProjectCli } from "./cli-project-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

test("Project lifecycle commands use the same Service permissions as Project edits", async () => {
  await withProjectCli((env) => {
    const created = runSigoCapture(env, ["project", "create", "Receipts", "--json"]);
    expect(created.code, created.output).toBe(0);
    const shortId = z
      .object({ project: z.object({ shortId: z.string() }) })
      .parse(JSON.parse(created.stdout)).project.shortId;
    const denied = runSigoCapture(env, ["project", "finish", shortId, "--via", "Codex", "--json"]);
    expect(denied.code, denied.output).toBe(2);
    expect(JSON.parse(denied.stdout)).toMatchObject({
      error: {
        message: "A person must manage the Project. Ask the Project lead or a Workspace Owner.",
      },
    });
    for (const [action, status] of [
      ["pause", "paused"],
      ["continue", "in_progress"],
      ["cancel", "canceled"],
      ["reopen", "in_progress"],
      ["finish", "completed"],
      ["reopen", "in_progress"],
    ] as const) {
      const result = runSigoCapture(env, ["project", action, shortId, "--json"]);
      expect(result.code, result.output).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ queued: false, project: { status } });
    }
    const read = runSigoCapture(env, ["project", "view", shortId, "--json"]);
    expect(read.code, read.output).toBe(0);
    expect(JSON.parse(read.stdout)).toMatchObject({ project: { status: "in_progress" } });
  });
});
