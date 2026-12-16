import {
  DaemonRpcError,
  INVALID_REQUEST_DOMAIN_CODE,
  OWNER_ONLY_DOMAIN_CODE,
  StatusCode,
  TERMINAL_UNAVAILABLE_DOMAIN_CODE,
  TerminalDirectoryService,
} from "@sigo/daemon-protocol";
import { TERMINAL_SCREENSHOT_STAGE_PATH } from "@sigo/terminals/contract";
import { describe, expect, test, vi } from "vitest";

import { dispatchProtoTerminalDirectoryRoute } from "../src/proto-terminal-directory.ts";
import type { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";

const SAMPLE_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==";

describe("dispatchProtoTerminalDirectoryRoute", () => {
  test("stages a screenshot via TerminalDirectoryService/StageScreenshot over Unix mux", async () => {
    const unary = vi.fn().mockResolvedValue({ path: "/tmp/core/files/t7/Screenshot.png" });
    const unix = { unary } as unknown as DesktopUnixDaemonConnection;
    const body = new TextEncoder().encode(
      JSON.stringify({
        target: { environmentId: "env-1", coreId: "core-1", address: "t7" },
        name: "Screenshot.png",
        base64: SAMPLE_PNG_B64,
      }),
    );

    const response = await dispatchProtoTerminalDirectoryRoute(unix, {
      path: TERMINAL_SCREENSHOT_STAGE_PATH,
      body,
      signal: AbortSignal.timeout(5_000),
    });

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ path: "/tmp/core/files/t7/Screenshot.png" });
    expect(unary).toHaveBeenCalledTimes(1);
    expect(unary.mock.calls[0]?.[0]).toBe(TerminalDirectoryService.method.stageScreenshot);
    const req = unary.mock.calls[0]?.[1] as {
      target: { environmentId: string; coreId: string; address: string };
      name: string;
      data: Uint8Array;
    };
    expect(req.target).toEqual({ environmentId: "env-1", coreId: "core-1", address: "t7" });
    expect(req.name).toBe("Screenshot.png");
    expect(Buffer.from(req.data).toString("base64")).toBe(SAMPLE_PNG_B64);
  });

  test("maps owner_only, invalid_request, and terminal_unavailable errors to stable HTTP statuses", async () => {
    const body = new TextEncoder().encode(
      JSON.stringify({
        target: { environmentId: "env-1", coreId: "core-1", address: "t7" },
        name: "Screenshot.png",
        base64: SAMPLE_PNG_B64,
      }),
    );

    const cases = [
      {
        error: new DaemonRpcError(StatusCode.PERMISSION_DENIED, OWNER_ONLY_DOMAIN_CODE, "owner"),
        status: 403,
        code: "owner_only",
      },
      {
        error: new DaemonRpcError(
          StatusCode.INVALID_ARGUMENT,
          INVALID_REQUEST_DOMAIN_CODE,
          "bad png",
        ),
        status: 400,
        code: "invalid_request",
      },
      {
        error: new DaemonRpcError(
          StatusCode.NOT_FOUND,
          TERMINAL_UNAVAILABLE_DOMAIN_CODE,
          "missing",
        ),
        status: 404,
        code: "terminal_unavailable",
      },
    ];

    for (const item of cases) {
      const unix = {
        unary: vi.fn().mockRejectedValue(item.error),
      } as unknown as DesktopUnixDaemonConnection;
      const response = await dispatchProtoTerminalDirectoryRoute(unix, {
        path: TERMINAL_SCREENSHOT_STAGE_PATH,
        body,
        signal: AbortSignal.timeout(5_000),
      });
      expect(response?.status).toBe(item.status);
      expect(await response?.json()).toEqual({ error: item.code });
    }
  });

  test("ignores non-screenshot paths", async () => {
    const unix = { unary: vi.fn() } as unknown as DesktopUnixDaemonConnection;
    const response = await dispatchProtoTerminalDirectoryRoute(unix, {
      path: "/api/core",
      signal: AbortSignal.timeout(5_000),
    });
    expect(response).toBeUndefined();
    expect(unix.unary).not.toHaveBeenCalled();
  });
});
