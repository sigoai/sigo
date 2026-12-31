import { openInboxFromPush } from "@sigo/notifications/client";
import type { InboxTarget } from "@sigo/notifications/contract";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useVerification } from "./use-inbox-verification.ts";

vi.mock("../account/refusal-messages.ts", () => ({
  refusalMessages: { device_revoked: "This phone was revoked on the computer." },
}));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn(() => ({ rpc: {} })) }));
vi.mock("@sigo/notifications/client", () => ({ openInboxFromPush: vi.fn() }));

const SERVICE = new URL("http://127.0.0.1:8791");
const TARGET: InboxTarget = {
  terminal: { environmentId: "env", coreId: "core", terminalId: "t1" },
};
const REFERENCE = { environmentId: "env", coreId: "core", terminalId: "t1" };

let latest: ReturnType<typeof useVerification> | undefined;

function Probe({ openTerminal }: { openTerminal: (reference: typeof REFERENCE) => void }) {
  const verification = useVerification(SERVICE, undefined, openTerminal);
  useEffect(() => {
    latest = verification;
  }, [verification]);
  return null;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush(times = 4) {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

afterEach(() => {
  vi.mocked(openInboxFromPush).mockReset();
});

describe("useVerification", () => {
  it("仍有效就打开终端", async () => {
    vi.mocked(openInboxFromPush).mockResolvedValue({
      status: "current",
      reference: REFERENCE,
    });
    const openTerminal = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe openTerminal={openTerminal} />));
    await act(async () => {
      latest?.verify({ environmentId: "env", target: TARGET });
      await flush();
    });
    expect(openTerminal).toHaveBeenCalledWith(REFERENCE);
    expect(latest?.verifying).toBe(false);
    act(() => renderer.unmount());
  });

  it("shows a notice without navigating when the request is already handled", async () => {
    vi.mocked(openInboxFromPush).mockResolvedValue({ status: "handled" });
    const openTerminal = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe openTerminal={openTerminal} />));
    await act(async () => {
      latest?.verify({ environmentId: "env", target: TARGET });
      await flush();
    });
    expect(openTerminal).not.toHaveBeenCalled();
    expect(latest?.notice).toEqual({
      text: "This request has already been handled.",
      failed: false,
    });
    act(() => renderer.unmount());
  });

  it("opens the terminal of a request that is no longer open, where the agent shows what it asks now", async () => {
    const request = { reference: REFERENCE, createdAt: 1, turn: 1, blockedAt: 2 };
    const openTerminal = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe openTerminal={openTerminal} />));
    for (const status of ["handled", "superseded", "unverifiable"] as const) {
      vi.mocked(openInboxFromPush).mockResolvedValue({ status });
      openTerminal.mockClear();
      await act(async () => {
        latest?.verify({ environmentId: "env", target: { request } });
        await flush();
      });
      expect(openTerminal).toHaveBeenCalledExactlyOnceWith(REFERENCE);
      expect(latest?.notice).toBeUndefined();
    }
    act(() => renderer.unmount());
  });

  it("surfaces the refusal message when device access was revoked", async () => {
    const { AccessRefused } = await import("../environment/join.ts");
    vi.mocked(openInboxFromPush).mockRejectedValue(new AccessRefused("device_revoked"));
    const openTerminal = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe openTerminal={openTerminal} />));
    await act(async () => {
      latest?.verify({ environmentId: "env", target: TARGET });
      await flush();
    });
    expect(openTerminal).not.toHaveBeenCalled();
    expect(latest?.notice).toEqual({
      text: "This phone was revoked on the computer.",
      failed: true,
    });
    act(() => renderer.unmount());
  });

  it("取消后迟到的核对结果不再劫持导航", async () => {
    const pending = deferred<Awaited<ReturnType<typeof openInboxFromPush>>>();
    vi.mocked(openInboxFromPush).mockReturnValue(pending.promise);
    const openTerminal = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe openTerminal={openTerminal} />));
    act(() => latest?.verify({ environmentId: "env", target: TARGET }));
    expect(latest?.verifying).toBe(true);

    act(() => latest?.cancel());
    expect(latest?.verifying).toBe(false);
    await act(async () => {
      pending.resolve({ status: "current", reference: REFERENCE });
      await flush();
    });
    expect(openTerminal).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});
