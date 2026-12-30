import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const target = z.strictObject({
  workspaceId: z.uuid(),
  pointId: z.uuid(),
  operator: z.uuid(),
  approver: z.uuid(),
  key: z.string().min(1).optional(),
});
const route = z.object({
  bindingId: z.string().min(1),
  recoveryGeneration: z.int().positive(),
  phase: z.string(),
});
const status = z.object({
  route,
  grantHash: digest,
  diffDigest: digest,
  pointDigest: digest,
  capturedAt: z.int().positive(),
});
type Driver = (phase: string, request: string) => Promise<unknown>;

export async function exerciseOperator(
  scenario: string,
  scope: { environment: string },
  execute: Driver,
) {
  const context = { ...scope, scenario, incidentId: crypto.randomUUID() };
  const call = (phase: string, data: object = {}) =>
    execute(phase, JSON.stringify({ ...context, ...data }));
  const { workspaceId, pointId, operator, approver, key } = target.parse(await call(scenario));
  if (operator === approver) throw new Error("Distinct staging identities required");
  const recover = async (action: "switch" | "undo" | "file", pointId: string) => {
    const base = {
      environment: scope.environment,
      incidentId: context.incidentId,
      operationId: crypto.randomUUID(),
      workspaceId,
      pointId,
      operator,
    };
    function operate(fields: object) {
      const issuedAt = Date.now();
      return call("operate", {
        statement: { ...base, ...fields, issuedAt, expiresAt: issuedAt + 300000 },
      });
    }
    const inspect = async () => status.parse(await operate({ action: "status" }));
    const before = await inspect();
    const { pointDigest, diffDigest, grantHash } = before;
    const { bindingId, recoveryGeneration } = before.route;
    if (before.route.phase !== "open") throw new Error("Unexpected source phase");
    const intent = {
      action,
      approver,
      pointDigest,
      diffDigest,
      grantHash,
      bindingId,
      recoveryGeneration,
    };
    if (action === "file") {
      z.object({ repaired: z.literal(true) }).parse(
        await operate({ ...intent, key: z.string().min(1).parse(key) }),
      );
      const after = (await inspect()).route;
      if (
        after.bindingId !== bindingId ||
        after.recoveryGeneration !== recoveryGeneration ||
        after.phase !== "open"
      )
        throw new Error("File repair moved the route");
      return { before, preserved: null };
    }
    await operate({ ...intent, step: "freeze" });
    const deadline = Date.now() + 120000;
    while (route.parse(await operate({ ...intent, step: "seal" })).phase !== "frozen") {
      if (Date.now() >= deadline) throw new Error("Writer drain timed out");
      await delay(500);
    }
    const { preserved, cutDigest } = z
      .object({ preserved: z.uuid(), cutDigest: digest })
      .parse(await operate({ ...intent, step: "preserve" }));
    const advance = (step: string) => operate({ ...intent, step, cutDigest });
    await advance("build");
    const smoke = route.parse(await advance("switch"));
    if (
      smoke.phase !== "smoke" ||
      smoke.recoveryGeneration <= recoveryGeneration ||
      smoke.bindingId === bindingId
    )
      throw new Error("Switched binding unverifiable");
    await advance("open");
    const after = (await inspect()).route;
    if (
      after.phase !== "open" ||
      after.bindingId !== smoke.bindingId ||
      after.recoveryGeneration !== smoke.recoveryGeneration
    )
      throw new Error("Opened binding unverifiable");
    return { before, preserved };
  };
  const { before, preserved } = await recover(scenario === "file" ? "file" : "switch", pointId);
  if (scenario === "undo") {
    await call("edit", { workspaceId });
    await recover("undo", z.uuid().parse(preserved));
  }
  const observation = z
    .record(z.string(), z.unknown())
    .parse(await call("verify", { workspaceId }));
  return {
    ...observation,
    id: context.incidentId,
    point: before.capturedAt,
    pointDigest: before.pointDigest,
    operator,
    approver,
  };
}
