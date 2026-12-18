import {
  CoreManagementService,
  createDaemonRpcServer,
  createDaemonRpcSession,
} from "@sigo/daemon-protocol";
import { environmentHello } from "@sigo/environment/contract";
import * as protoHello from "@sigo/environment/proto-hello";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import * as workerBridge from "../environment/channel-worker-bridge.ts";
import { computerWorkbench, resolveWorkbench } from "./workbench-context.ts";

const LOCAL = "6f1c2b0a-5d3e-4f7a-9b8c-1d2e3f4a5b6c";

test("desktop and browser resolve the same Local owner client and route Environment RPC calls into it", async () => {
  const resolve = (host: DesktopWorkbench | undefined) =>
    resolveWorkbench({ host, localEnvironmentId: LOCAL, service: undefined, environmentId: LOCAL });
  const [left, right] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(left, "initiator"),
    openLocalSession(right, "responder"),
  ]);
  const server = createDaemonRpcServer(serverSession);
  const calls = vi.fn(() => ({ id: LOCAL, name: "Local" }));
  server.handleUnary(CoreManagementService.method.getLocalEnvironment, calls);
  const protoSession = createDaemonRpcSession({
    open: (options) => clientSession.openStream(options),
    isGateError: () => false,
  });
  const hello = vi.spyOn(protoHello, "requestProtoEnvironmentHello").mockResolvedValue({
    daemon: environmentHello("1.0.0"),
    result: { kind: "compatible", protocolVersion: 1, features: [] },
  });
  const attach = vi.spyOn(workerBridge, "attachWebChannel").mockReturnValue({
    openTerminalRecords: () => {
      throw new Error("Unexpected feature stream.");
    },
    topic() {
      throw new Error("Unexpected topic subscription.");
    },
    followInbox: () => () => {},
    approvalStatus: () => ({ state: { status: "live" } }),
    cancelApproval: async () => {},
    protoSession: () => protoSession,
    probe() {},
    detach() {},
    retire() {},
  });
  try {
    const desktop = resolve({ titleBar: "native" } as unknown as DesktopWorkbench);
    const browser = resolve(undefined);
    expect(desktop?.client.target.via).toBe("local");
    expect(desktop?.client).toBe(browser?.client);
    if (!desktop || !browser) throw new Error("Missing Local owner client.");
    for (const workbench of [desktop, browser]) {
      await expect(
        workbench.client.rpc.unary(CoreManagementService.method.getLocalEnvironment, {}),
      ).resolves.toMatchObject({ id: LOCAL, name: "Local" });
    }
    expect(hello).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(calls).toHaveBeenCalledTimes(2);
  } finally {
    protoSession.close();
    server.dispose();
    clientSession.close();
    serverSession.close();
    hello.mockRestore();
    attach.mockRestore();
  }
});

describe("工作台身份（SIGO-296）", () => {
  const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

  test("同一组输入求出同一个对象：换地址（新的 search、新的 URL 实例）不让整棵工作台跟着重渲染", () => {
    const host = { titleBar: "native" } as unknown as DesktopWorkbench;
    const resolve = (service: string | undefined, environmentId = LOCAL) =>
      resolveWorkbench({
        host,
        localEnvironmentId: LOCAL,
        service: service === undefined ? undefined : new URL(service),
        environmentId,
      });
    const browser = (service: string) =>
      resolveWorkbench({
        host: undefined,
        localEnvironmentId: LOCAL,
        service: new URL(service),
        environmentId: OTHER,
      });
    expect(resolve(undefined)).toBe(resolve(undefined));
    expect(browser("https://a.example")).toBe(browser("https://a.example"));
    expect(browser("https://a.example")).not.toBe(browser("https://b.example"));
    expect(resolve(undefined)).not.toBe(
      resolveWorkbench({
        host: undefined,
        localEnvironmentId: LOCAL,
        service: undefined,
        environmentId: LOCAL,
      }),
    );
  });

  test("常挂的每台电脑那一层的工作台按 (工作台, 电脑) 给同一个对象", () => {
    const workbench = resolveWorkbench({
      host: undefined,
      localEnvironmentId: LOCAL,
      service: new URL("https://a.example"),
      environmentId: LOCAL,
    });
    if (!workbench) throw new Error("本机工作台应当求得出来");
    const other = computerWorkbench(workbench, OTHER);
    expect(computerWorkbench(workbench, OTHER)).toBe(other);
    expect(other).toMatchObject({ environmentId: OTHER, local: false });
    expect(other.client.target.via).toBe("relay");
    expect(computerWorkbench(workbench, LOCAL).client).toBe(workbench.client);
  });
});
