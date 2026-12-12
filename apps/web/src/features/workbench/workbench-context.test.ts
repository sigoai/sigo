import { ENVIRONMENT_HELLO_PATH } from "@sigo/environment/contract";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { computerWorkbench, resolveWorkbench } from "./workbench-context.ts";

// How the local computer connects depends only on the local environment connection dimension (ADR-0014):
// both the desktop window and a local browser use same-origin `/api` (desktop forwards same-origin requests to Host daemon via the workbench protocol); Host only determines native shell capabilities and where account credentials come from.

const LOCAL = "6f1c2b0a-5d3e-4f7a-9b8c-1d2e3f4a5b6c";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function requestedPath(host: DesktopWorkbench | undefined) {
  const workbench = resolveWorkbench({
    host,
    localEnvironmentId: LOCAL,
    service: undefined,
    environmentId: LOCAL,
  });
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(
        typeof input === "string" ? new URL(input, window.location.href) : input,
        init,
      );
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path === ENVIRONMENT_HELLO_PATH)
        return Response.json({
          daemon: { appVersion: "0.0.0", protocolVersion: [1], features: [] },
          result: { kind: "compatible", protocolVersion: 1, features: [] },
        });
      return Response.json({});
    }),
  );
  await workbench?.client.api.post("http://page.test/api/terminals", { json: {} }).json();
  return { workbench, paths };
}

describe("本机电脑的接口", () => {
  test("桌面与本机浏览器同一种本机连接：同源 `/api`，不改写路径", async () => {
    const desktop = await requestedPath({ titleBar: "native" } as unknown as DesktopWorkbench);
    const browser = await requestedPath(undefined);
    expect(desktop.workbench?.client.target.via).toBe("local");
    expect(desktop.workbench?.client).toBe(browser.workbench?.client);
    expect(desktop.paths).toEqual([ENVIRONMENT_HELLO_PATH, "/api/terminals"]);
    expect(browser.paths).toEqual(["/api/terminals"]);
  });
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
