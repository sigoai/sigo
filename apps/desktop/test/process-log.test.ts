import { coreLogEntrySchema } from "@sigo/environment/contract";
import { describe, expect, it } from "vitest";

import { DesktopProcessLog } from "../src/process-log.ts";

describe("DesktopProcessLog 结构化诊断日志（Spec A2）", () => {
  it("records Host daemon exit, holder exit, and restart without leaking sensitive diagnostics", () => {
    let now = 1_700_000_000_000;
    const log = new DesktopProcessLog(() => (now += 100));

    // Do not emit a redundant entry on initial normal startup
    log.recordHostDaemon({ kind: "running", attempt: 0, recovered: false });
    expect(log.entries()).toHaveLength(0);

    log.recordHostDaemon({ kind: "exited", exitCode: 137, attempt: 1 });
    log.recordHostDaemon({ kind: "running", attempt: 1, recovered: true });
    log.recordHostDaemon({ kind: "holder_exited" });
    log.recordHostDaemon({ kind: "running", attempt: 0, recovered: true });

    const entries = log.entries();
    expect(entries).toHaveLength(4);
    for (const entry of entries) {
      expect(coreLogEntrySchema.safeParse(entry).success).toBe(true);
    }
    expect(entries[0]).toMatchObject({
      scope: "companion",
      kind: "reconnecting",
      stage: "close",
      code: "exit_137",
      outcome: "reconnecting",
      attempt: 1,
    });
    expect(entries[1]).toMatchObject({
      scope: "companion",
      kind: "connected",
      stage: "connect",
      code: "ok",
      outcome: "recovered",
      attempt: 1,
    });
    expect(entries[2]).toMatchObject({
      scope: "companion",
      kind: "reconnecting",
      stage: "close",
      code: "holder_exited",
      outcome: "reconnecting",
    });
    expect(entries[3]).toMatchObject({
      scope: "companion",
      kind: "connected",
      outcome: "recovered",
    });
  });
});
