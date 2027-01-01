import { expect } from "@playwright/test";
import { z } from "zod";

import { runSigoCapture } from "./host-daemon-fixture.ts";

/** Relations read and write the same without a daemon, and a bad file creates nothing. */
export function checkTaskRelations(env: NodeJS.ProcessEnv) {
  const plan = (blockedBy: string) =>
    JSON.stringify({
      subTasks: [
        { key: "a", title: "A" },
        { title: "B", blockedBy: [blockedBy] },
      ],
    });
  const from = ["task", "create", "--from", "-", "--parent", "PAY-1", "--json"];
  const bad = runSigoCapture(env, from, plan("PAY-99"));
  expect(bad.code, bad.output).toBe(2);
  expect(JSON.parse(bad.stdout).error.message).toBe(
    'subTasks[1].blockedBy[0]: "PAY-99" is neither a key in the file nor a Task of this Workspace.',
  );
  const batch = runSigoCapture(env, from, plan("a"));
  expect(batch.code, batch.output).toBe(0);
  const [first, second] = z
    .object({ tasks: z.array(z.object({ task: z.object({ identifier: z.string() }) })) })
    .parse(JSON.parse(batch.stdout)).tasks;
  const next = runSigoCapture(env, ["task", "next", "PAY-1", "--json"]);
  expect(next.code, next.output).toBe(0);
  expect(JSON.parse(next.stdout)).toMatchObject({
    ready: [{ title: "A" }],
    waiting: [{ title: "B", waitingOn: [{ identifier: first?.task.identifier }] }],
    cache: null,
  });
  const view = runSigoCapture(env, ["task", "view", second?.task.identifier ?? ""]);
  expect(view.stdout).toContain(`Waiting on ${first?.task.identifier}`);
}
