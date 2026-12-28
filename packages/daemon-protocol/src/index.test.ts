import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import * as generated from "./gen/index.ts";
import * as entry from "./index.ts";

describe("package entrypoint", () => {
  it("re-exports every generated schema, enum, and service", () => {
    const exported = new Map<string, unknown>(Object.entries(entry));
    const missing = Object.entries(generated)
      .filter(([name, value]) => exported.get(name) !== value)
      .map(([name]) => name);

    expect(missing).toEqual([]);
  });

  it("exposes enums declared inside messages", () => {
    expect(entry).toMatchObject({
      DecidePublicationConsentRequest_Choice: {
        UNSPECIFIED: 0,
        KEEP_ON_SIGO: 1,
        KEEP_ON_COMPUTER: 2,
      },
      SubmitPublicationResponse_Outcome: {
        UNSPECIFIED: 0,
        WAITING_FOR_OWNER: 1,
        QUEUED: 2,
        PUBLISHED: 3,
      },
    });
  });

  it("re-exports generated DOMAIN_CODES matching domain_codes.json and removes handwritten *_DOMAIN_CODE constants", () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const raw = readFileSync(path.join(repoRoot, "proto/sigo/rpc/v1/domain_codes.json"), "utf8");
    const parsed: { codes: string[] } = JSON.parse(raw);
    const expected = Object.fromEntries(parsed.codes.map((code) => [code.toUpperCase(), code]));

    expect(entry.DOMAIN_CODES).toEqual(expected);

    const legacyConstants = Object.keys(entry).filter((key) => key.endsWith("_DOMAIN_CODE"));
    expect(legacyConstants).toEqual([]);
  });

  it("keeps the codec, framing, error, and RPC runtime exports and consolidated proto symbols", () => {
    expect(entry).toMatchObject({
      createProto: expect.any(Function),
      decodeProto: expect.any(Function),
      encodeProto: expect.any(Function),
      encodeOpenHeader: expect.any(Function),
      decodeResponseFrame: expect.any(Function),
      DaemonRpcError: expect.any(Function),
      createDaemonRpcClient: expect.any(Function),
      createDaemonRpcServer: expect.any(Function),
      METHOD_TERMINAL_RECORDS: "/sigo.terminals.v1.TerminalService/Records",
    });

    expect(entry.EnvironmentService.method.ping.path).toBe(
      "/sigo.environment.v1.EnvironmentService/Ping",
    );
    expect(entry.EnvironmentService.method.prepareRestart.path).toBe(
      "/sigo.environment.v1.EnvironmentService/PrepareRestart",
    );
    expect(entry.EnvironmentService.method.mutateEnvironment.path).toBe(
      "/sigo.environment.v1.EnvironmentService/MutateEnvironment",
    );
    expect(entry.EnvironmentService.method.refreshLink.path).toBe(
      "/sigo.environment.v1.EnvironmentService/RefreshLink",
    );
    expect(entry.PeerEnvironmentService.typeName).toBe(
      "sigo.environment.v1.PeerEnvironmentService",
    );
    expect(entry.PeerEnvironmentTargetService.typeName).toBe(
      "sigo.environment.v1.PeerEnvironmentTargetService",
    );
    expect(entry.TerminalService.typeName).toBe("sigo.terminals.v1.TerminalService");
    expect(entry.TasksService.method.listLocalTasks.path).toBe(
      "/sigo.tasks.v1.TasksService/ListLocalTasks",
    );
    expect(entry.TasksService.method.reportAttempt.path).toBe(
      "/sigo.tasks.v1.TasksService/ReportAttempt",
    );
    expect(entry.BotsService.method.deleteBot.path).toBe("/sigo.bots.v1.BotsService/DeleteBot");
    expect(entry.BotsService.method).not.toHaveProperty("listLocalTasks");
    expect(entry.BotsService.method).not.toHaveProperty("reportAttempt");
    expect(entry.LivePreviewService.method.openLivePreview.path).toBe(
      "/sigo.bots.v1.LivePreviewService/OpenLivePreview",
    );
    expect(entry.LivePreviewService.method.wakeLivePreview.path).toBe(
      "/sigo.bots.v1.LivePreviewService/WakeLivePreview",
    );
    expect(entry.OwnerAccessService.method.issueAddDeviceCode.path).toBe(
      "/sigo.access.v1.OwnerAccessService/IssueAddDeviceCode",
    );
    expect(entry.DeviceAccessService.method.redeemAddDeviceCode.path).toBe(
      "/sigo.access.v1.DeviceAccessService/RedeemAddDeviceCode",
    );
    expect(entry.TerminalRefSchema.desc.typeName).toBe("sigo.terminals.v1.TerminalRef");
    expect(entry.EnvironmentCatalogSchema.desc.typeName).toBe(
      "sigo.terminals.v1.EnvironmentCatalog",
    );
    expect("ComputerService" in entry).toBe(false);
    expect("RemoteComputerService" in entry).toBe(false);
    expect("RemoteComputerTargetService" in entry).toBe(false);
  });

  it("excludes internal Runtime proto definitions from TypeScript codegen", () => {
    const genDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "gen");
    expect(existsSync(path.join(genDir, "sigo/runtime"))).toBe(false);
    expect("RuntimeInternalService" in generated).toBe(false);
    expect("RuntimeInternalService" in entry).toBe(false);
    expect("AttemptTerminalService" in entry).toBe(false);
  });
});
