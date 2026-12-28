import { expect } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

export async function checkTaskAssignment(
  env: NodeJS.ProcessEnv,
  service: TestService,
  account: TestAccount,
  id: string,
) {
  for (const command of ["list", "create", "edit"]) {
    const help = runSigoCapture(env, ["task", command, "--help"]);
    expect(help.stdout).toContain("--assignee");
    expect(help.stdout).not.toContain("--owner");
    const completion = runSigoCapture(env, ["__complete", "bash", "task", command, "--ass"]);
    expect(completion.stdout).toBe("--assignee\n");
    expect(runSigoCapture(env, ["__complete", "bash", "task", command, "--owner"]).stdout).toBe("");
    expect(
      runSigoCapture(env, ["__complete", "bash", "task", command, "--assignee", ""]).stdout,
    ).toBe("me\nnone\n");
  }
  const unlinked = runSigoCapture(env, ["task", "list", "--assignee", "me", "--json"]);
  expect(unlinked.code).toBe(3);
  expect(JSON.parse(unlinked.stdout)).toMatchObject({ error: { next: "sigo computer link" } });
  const d1 = await service.d1();
  const member = await createTestAccount(d1);
  const guest = await createTestAccount(d1);
  await addWorkspaceMember(d1, id, member, { invitedBy: account });
  await addWorkspaceMember(d1, id, guest, { role: "guest", invitedBy: account });
  const create = runSigoCapture(env, [
    "task",
    "create",
    "Reconcile accounts",
    "--assignee",
    member.email.toUpperCase(),
    "--json",
  ]);
  expect(create.code, create.output).toBe(0);
  expect(JSON.parse(create.stdout)).toMatchObject({
    queued: false,
    task: {
      identifier: "PAY-2",
      title: "Reconcile accounts",
      assignee: { kind: "member", accountId: member.accountId },
    },
  });
  expect(runSigoCapture(env, ["task", "view", "PAY-2"]).stdout).toContain(
    `Assignee: ${member.accountId}`,
  );
  for (const [email, reason] of [
    [guest.email, "Guests cannot be assigned"],
    ["missing@example.test", "No Workspace member"],
  ] as const) {
    const invalid = runSigoCapture(env, ["task", "edit", "PAY-2", "--assignee", email, "--json"]);
    expect(invalid.code, invalid.output).toBe(2);
    expect(JSON.parse(invalid.stdout).error.message).toContain(reason);
  }
  const edit = runSigoCapture(env, [
    "task",
    "edit",
    "PAY-2",
    "--title",
    "Match invoices",
    "--assignee",
    account.accountId,
    "--json",
  ]);
  expect(edit.code, edit.output).toBe(0);
  expect(JSON.parse(edit.stdout)).toMatchObject({
    queued: false,
    task: { title: "Match invoices", assignee: { kind: "member", accountId: account.accountId } },
  });
  const clear = runSigoCapture(env, ["task", "edit", "PAY-2", "--assignee", "none", "--json"]);
  expect(clear.code, clear.output).toBe(0);
  expect(JSON.parse(clear.stdout)).toMatchObject({ task: { assignee: null } });
  expect(runSigoCapture(env, ["task", "view", "PAY-2"]).stdout).toContain("Assignee: Unassigned");
  const linked = runSigoCapture(env, ["computer", "link", "--json"]);
  expect(linked.code, linked.output).toBe(0);
  const assigned = runSigoCapture(env, ["task", "edit", "PAY-1", "--assignee", "me", "--json"]);
  expect(assigned.code, assigned.output).toBe(0);
  expect(JSON.parse(assigned.stdout)).toMatchObject({
    task: { assignee: { kind: "member", accountId: account.accountId } },
  });
  for (const [filter, expected] of [
    ["me", ["PAY-1"]],
    ["none", ["PAY-2"]],
  ] as const) {
    const list = runSigoCapture(env, ["task", "list", "--assignee", filter, "--json"]);
    expect(list.code, list.output).toBe(0);
    expect(
      JSON.parse(list.stdout).tasks.map((task: { identifier: string }) => task.identifier),
    ).toEqual(expected);
  }
}
