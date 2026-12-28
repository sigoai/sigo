import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";
import { z } from "zod";

import { CREATE_TASK_LABEL_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

export async function seedTaskFields(
  root: string,
  mutateTask: (type: string, payload: object) => Promise<Response>,
) {
  const projectId = crypto.randomUUID();
  expect(
    (
      await mutateTask(CREATE_PROJECT_MUTATION, {
        id: projectId,
        name: "Ledger",
      })
    ).status,
  ).toBe(200);
  for (const label of ["Bug", "Priority"]) {
    expect(
      (
        await mutateTask(CREATE_TASK_LABEL_MUTATION, {
          id: label.toLowerCase(),
          name: label,
        })
      ).status,
    ).toBe(200);
  }
  const file = join(root, "requirements.md");
  writeFileSync(file, "Plan\n\n- Verify totals\n");

  return { projectId, file };
}

export async function checkOfflineTaskFields(
  cliEnv: NodeJS.ProcessEnv,
  projectId: string,
  file: string,
  taskId: string,
) {
  const create = runSigoCapture(cliEnv, [
    "task",
    "create",
    "Queued Task",
    "--description-file",
    file,
    "--add-label",
    "Bug",
    "--project",
    "Ledger",
    "--no-wait",
    "--json",
  ]);
  expect(create.code, create.output).toBe(0);
  const pending = z
    .object({ id: z.uuid(), mutationId: z.uuid(), queued: z.literal(true) })
    .parse(JSON.parse(create.stdout));
  const optimistic = runSigoCapture(cliEnv, ["task", "view", pending.id, "--json"]);
  expect(optimistic.code, optimistic.output).toBe(0);
  expect(JSON.parse(optimistic.stdout)).toMatchObject({
    task: {
      id: pending.id,
      title: "Queued Task",
      number: null,
      descriptionMarkdown: "Plan\n\n- Verify totals\n",
      labelIds: ["bug"],
      projectId,
    },
  });
  const offlineEdit = runSigoCapture(
    cliEnv,
    [
      "task",
      "edit",
      pending.id,
      "--parent",
      "PAY-1",
      "--description-file",
      "-",
      "--remove-label",
      "Bug",
      "--add-label",
      "Priority",
      "--no-wait",
      "--json",
    ],
    "Offline\n\nRequirements",
  );
  expect(offlineEdit.code, offlineEdit.output).toBe(0);
  expect(JSON.parse(offlineEdit.stdout)).toMatchObject({ queued: true });
  const local = runSigoCapture(cliEnv, ["task", "view", pending.id]);
  expect(local.stdout).toContain("Offline\n\nRequirements");
  expect(local.stdout).toContain("Priority");
  expect(local.stdout).toContain("PAY-1");
  expect(local.stdout).not.toContain("Bug");
  const invalid = runSigoCapture(cliEnv, [
    "task",
    "edit",
    pending.id,
    "--add-label",
    "Unknown",
    "--json",
  ]);
  expect(invalid.code, invalid.output).toBe(2);
  expect(invalid.stdout).toContain("label");
  expect(
    JSON.parse(runSigoCapture(cliEnv, ["task", "view", pending.id, "--json"]).stdout),
  ).toMatchObject({
    task: {
      parentTaskId: taskId,
      labelIds: ["priority"],
      descriptionMarkdown: "Offline\n\nRequirements",
    },
  });
}

export async function checkSyncedTaskFields(
  liveEnv: NodeJS.ProcessEnv,
  projectId: string,
  file: string,
  taskId: string,
) {
  await expect
    .poll(() => JSON.parse(runSigoCapture(liveEnv, ["task", "view", "PAY-2", "--json"]).stdout))
    .toMatchObject({
      task: {
        parentTaskId: taskId,
        labelIds: ["priority"],
        descriptionMarkdown: "Offline\n\nRequirements",
      },
    });
  const clear = runSigoCapture(liveEnv, [
    "task",
    "edit",
    "PAY-2",
    "--parent",
    "none",
    "--project",
    "none",
    "--description",
    "",
    "--json",
  ]);
  expect(clear.code, clear.output).toBe(0);
  expect(JSON.parse(clear.stdout)).toMatchObject({
    task: { parentTaskId: null, projectId: null, descriptionMarkdown: "" },
  });
  for (const [source, input, expected] of [
    [["--description", "Inline"], "", "Inline"],
    [["--description-file", "-"], "Stdin", "Stdin"],
  ] as const) {
    const write = runSigoCapture(
      liveEnv,
      ["task", "create", "Child", "--parent", "PAY-1", ...source, "--json"],
      input,
    );
    expect(write.code, write.output).toBe(0);
    expect(JSON.parse(write.stdout)).toMatchObject({
      task: { descriptionMarkdown: expected, parentTaskId: taskId },
    });
  }
  const fromFile = runSigoCapture(liveEnv, [
    "task",
    "edit",
    "PAY-2",
    "--description-file",
    file,
    "--project",
    "Ledger",
    "--json",
  ]);
  expect(fromFile.code, fromFile.output).toBe(0);
  expect(JSON.parse(fromFile.stdout)).toMatchObject({
    task: { descriptionMarkdown: "Plan\n\n- Verify totals\n", projectId },
  });
  expect(runSigoCapture(liveEnv, ["task", "view", "PAY-2"]).stdout).toContain("Ledger");
}
