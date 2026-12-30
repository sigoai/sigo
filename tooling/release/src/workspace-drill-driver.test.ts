import { expect, it } from "vitest";

import { driveStage } from "./workspace-drill-driver.ts";

const scope = {
  schema: 1,
  environment: "isolated-staging",
  candidate: "1".repeat(40),
  profile: "small",
  run: crypto.randomUUID(),
  seed: 0,
};
it("refuses namespace reuse and a wrong candidate before synthetic fault injection", () => {
  const site = () => ({ ...scope, synthetic: true, dedicatedResources: true, namespace: "shared" });
  expect(() => driveStage("provision", scope, site, () => null)).toThrow(/namespace/u);
  expect(() =>
    driveStage("write", { ...scope, environment: "production" }, site, () => null),
  ).toThrow(Error);
});
it("requires a confirmed CLI write and a separate network read before reporting client evidence", () => {
  const workspaceId = crypto.randomUUID();
  const request = { ...scope, scenario: "write", incidentId: crypto.randomUUID(), workspaceId };
  const site = (phase: string) =>
    phase === "client"
      ? {
          workspaceId,
          key: "PAY",
          token: "synthetic",
          origin: "https://" + scope.run + ".drill.example.test",
        }
      : {};
  const calls: string[] = [];
  let title = "";
  const cli = (args: string[]) => {
    calls.push(args.join(" "));
    if (args[1] === "list") return { workspace: { id: workspaceId }, cache: null, tasks: [] };
    if (args[1] === "create") {
      title = args[2] ?? "";
      return { queued: false, task: { identifier: "PAY-1", title } };
    }
    return { workspace: { id: workspaceId }, cache: null, task: { identifier: "PAY-1", title } };
  };
  expect(driveStage("verify", request, site, cli)).toMatchObject({
    cli: { receipt: expect.stringMatching(/^[0-9a-f]{64}$/u) },
  });
  expect(calls).toHaveLength(3);
  expect(() =>
    driveStage("verify", request, site, (args) =>
      args[1] === "create" ? { queued: true } : cli(args),
    ),
  ).toThrow(Error);
});

it("rejects non-undo edits and overlapping controls before invoking a client", () => {
  const workspaceId = crypto.randomUUID();
  const request = { ...scope, scenario: "write", incidentId: crypto.randomUUID() };
  const unexpected = () => {
    throw new Error("Unexpected side effect");
  };
  expect(() => driveStage("edit", { ...request, workspaceId }, unexpected, unexpected)).toThrow(
    /intervening edit/u,
  );
  const statement = {
    environment: scope.environment,
    incidentId: request.incidentId,
    operationId: crypto.randomUUID(),
    workspaceId,
    step: "seal",
  };
  expect(() =>
    driveStage(
      "operate",
      { ...request, statement },
      () => ({
        workspaceId,
        key: "PAY",
        token: "synthetic",
        origin: "https://" + scope.run + ".drill.example.test",
      }),
      unexpected,
    ),
  ).toThrow(/Overlapping control/u);
});
