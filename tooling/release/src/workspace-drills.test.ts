import { expect, it } from "vitest";

import { drillFixture } from "./drill-fixture.ts";
import { checkReport } from "./workspace-drills.ts";

const now = Date.now();
const candidate = "2".repeat(40);

it("requires the exact release and current periodic runs from private staging", () => {
  const report = drillFixture("release", now);
  expect(() => checkReport(report, "release", "1".repeat(40), now)).toThrow(
    /Workspace recovery drill/u,
  );
  expect(() => checkReport({ ...report, environment: "local" }, "release", candidate, now)).toThrow(
    /Workspace recovery drill/u,
  );
  expect(() => checkReport(report, "release", candidate, now - 1)).toThrow(
    /Workspace recovery drill/u,
  );
  expect(() =>
    checkReport(drillFixture("small", now), "small", candidate, now + 604800001),
  ).toThrow(/Workspace recovery drill/u);
});

it("requires each incident with independent authorization, zero violations, all clients and control continuity", () => {
  const report = drillFixture("full", now);
  expect(() => checkReport(report, "full", candidate, now)).not.toThrow(
    /Workspace recovery drill/u,
  );
  for (const incident of Object.keys(report.incidents)) {
    const incomplete = structuredClone(report);
    Reflect.deleteProperty(incomplete.incidents, incident);
    expect(() => checkReport(incomplete, "full", candidate, now)).toThrow(
      /Workspace recovery drill/u,
    );
  }
  for (const patch of [
    { unauthorized: 1 },
    { replayed: 1 },
    { unexplained: 1 },
    { approver: report.incidents.write.operator },
    { web: null },
    { desktop: null },
    { cli: null },
    { control: null },
    { body: "sensitive" },
  ]) {
    const invalid = structuredClone(report);
    Object.assign(invalid.incidents.write, patch);
    expect(() => checkReport(invalid, "full", candidate, now)).toThrow(/Workspace recovery drill/u);
  }
});

it("derives RPO, RTO and impact independently and rejects missed targets or impossible timelines", () => {
  const report = drillFixture("capacity", now);
  expect(checkReport(report, "capacity", candidate, now).incidents.write.metrics).toEqual({
    rpo: 900000,
    rto: 5000,
    detectionDelay: 3000,
    rollback: 900000,
    impact: 904000,
  });
  for (const patch of [
    {
      point: now - 910001,
      restored: now - 910001,
      control: { ...report.incidents.write.control, start: now - 910001 },
    },
    { reported: now + 1 },
    { approved: now - 2000 },
    {
      point: now - 8102001,
      restored: now - 8102001,
      damage: now - 7202001,
      reported: now - 7202001,
      control: {
        ...report.incidents.write.control,
        start: now - 8102001,
        writes: 1000,
        observed: 1000,
      },
    },
    { frozen: now },
    { detected: now - 7203000 },
    { control: { ...report.incidents.write.control, observed: 2 } },
  ]) {
    const invalid = structuredClone(report);
    Object.assign(invalid.incidents.write, patch);
    expect(() => checkReport(invalid, "capacity", candidate, now)).toThrow(
      /Workspace recovery drill/u,
    );
  }
  for (const patch of [
    { barrierMs: 1000 },
    { captureP99Ms: 250 },
    { purged: now + 1 },
    { deleted: now - 86401001 },
    { format: 2 },
    { protectedGapMs: 900001 },
    { scale: { rows: 999, rooms: 12, bytes: 200000 } },
  ]) {
    expect(() => checkReport({ ...report, ...patch }, "capacity", candidate, now)).toThrow(
      /Workspace recovery drill/u,
    );
  }
});

it("invalidates the previous run before staging and cleans up after a failed injection", async () => {
  const { runDrill } = await import("./run-workspace-drill.ts");
  const events: string[] = [];
  await expect(
    runDrill(
      "full",
      candidate,
      async (phase, input) => {
        events.push(phase);
        if (phase === "write") throw new Error("aborted");
        const { run } = JSON.parse(input);
        return {
          run,
          candidate,
          environment: "isolated-staging",
          synthetic: true,
          dedicatedResources: true,
        };
      },
      async (key) => {
        events.push(key);
      },
    ),
  ).rejects.toThrow("aborted");
  expect(events).toEqual(["full", "provision", "write", "cleanup"]);
});

it("refuses faults outside a fresh, isolated, synthetic deployment of the exact candidate", async () => {
  const { runDrill } = await import("./run-workspace-drill.ts");
  const events: string[] = [];
  await expect(
    runDrill(
      "small",
      candidate,
      async (phase) => {
        events.push(phase);
        return { environment: "production" };
      },
      async (key) => {
        events.push(key);
      },
    ),
  ).rejects.toThrow(/isolated-staging/u);
  expect(events).toEqual(["small", "provision", "cleanup"]);
});

it("drives the private operator through preservation and rechecks the opened generation before publishing", async () => {
  const { runDrill } = await import("./run-workspace-drill.ts");
  const fixture = drillFixture("small", Date.now());
  const { incidents, ...measurements } = fixture;
  const steps: string[] = [];
  const published: string[] = [];
  let buildDigest: unknown;
  let generation = 1;
  const digest = "d".repeat(64);
  const claim = {
    workspaceId: crypto.randomUUID(),
    pointId: crypto.randomUUID(),
    operator: incidents.write.operator,
    approver: incidents.write.approver,
  };
  const result = await runDrill(
    "small",
    candidate,
    async (phase, input) => {
      const request = JSON.parse(input);
      if (phase === "provision")
        return {
          candidate,
          run: request.run,
          environment: "isolated-staging",
          synthetic: true,
          dedicatedResources: true,
        };
      if (phase === "write") return claim;
      if (phase === "verify") return incidents.write;
      if (phase === "cleanup") return digest;
      if (phase === "purge") return measurements;
      if (phase !== "operate") throw new Error("unexpected phase");
      const { step, action } = request.statement;
      steps.push(step ?? action);
      if (step === "switch") generation++;
      const route = {
        bindingId: "target" + generation,
        recoveryGeneration: generation,
        phase: "open",
      };
      if (action === "status")
        return {
          route,
          grantHash: digest,
          diffDigest: digest,
          pointDigest: digest,
          capturedAt: incidents.write.point,
        };
      if (step === "preserve") return { preserved: crypto.randomUUID(), cutDigest: digest };
      if (step === "build") buildDigest = request.statement.cutDigest;
      return { ...route, phase: step === "seal" ? "frozen" : step === "switch" ? "smoke" : "open" };
    },
    async (name) => {
      published.push(name);
    },
  );
  expect(buildDigest).toBe(digest);
  expect(steps).toEqual([
    "status",
    "freeze",
    "seal",
    "preserve",
    "build",
    "switch",
    "open",
    "status",
  ]);
  expect(published).toEqual(["small", "archive-" + result.run, "small"]);
});
