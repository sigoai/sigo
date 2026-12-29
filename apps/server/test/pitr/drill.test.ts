import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Miniflare } from "miniflare";
import { it, expect } from "vitest";

it("requires authorization and compares two real synthetic Workspace snapshots before PITR", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pitr-"));
  const key = crypto.randomUUID();
  try {
    execFileSync(
      join(import.meta.dirname, "..", "..", "node_modules", ".bin", "wrangler"),
      [
        "deploy",
        "--dry-run",
        "--name",
        "sigo-pitr-local-test",
        "-c",
        "test/pitr/wrangler.json",
        "--outdir",
        dir,
      ],
      { cwd: join(import.meta.dirname, "..", ".."), stdio: "pipe" },
    );
    const mf = new Miniflare({
      modules: [{ type: "ESModule", path: join(dir, "worker.js") }],
      modulesRoot: dir,
      compatibilityDate: "2026-02-01",
      compatibilityFlags: ["nodejs_compat"],
      bindings: { DRILL_TOKEN: key },
      durableObjects: {
        WORKSPACE_STORE: { className: "DrillStore", useSQLite: true },
        COLLAB_ROOM: { className: "DrillRoom", useSQLite: true },
        PROBE: { className: "Probe", useSQLite: true },
        GATE: { className: "DrillGate", useSQLite: true },
      },
    });
    try {
      const post = (path: string, token = key) =>
        mf.dispatchFetch("https://drill/" + path, {
          method: "POST",
          headers: { Authorization: "Bearer " + token },
        });
      expect((await post("seed", "bad")).status).toBe(403);
      expect((await post("target")).status).toBe(423);
      const seeded = await (await post("seed")).json();
      expect(seeded).toMatchObject({
        phase: "seed",
        target: { digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
        control: { digest: expect.any(String) },
      });
      expect(JSON.stringify(seeded)).not.toContain("clean body");
      expect((await post("target")).status).toBe(200);
      expect((await post("freeze")).status).toBe(200);
      expect((await post("target")).status).toBe(423);
      expect((await post("control")).status).toBe(200);
      expect((await post("resume")).status).toBe(409);
      expect((await post("seed")).status).toBe(409);
      expect((await post("damage")).status).toBe(200);
      // Miniflare cannot schedule a remote PITR restore. Keep the gate locked on failure.
      expect((await post("interrupt")).status).toBe(503);
      expect((await post("target")).status).toBe(423);
      expect(await (await post("cleanup")).json()).toEqual({ cleared: 6 });
    } finally {
      await mf.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
