import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import { useLivePreview } from "./use-live-preview.ts";

function setup(desktopHost?: DesktopHost) {
  const mutate = vi.fn();
  const { result } = renderHook(() =>
    useLivePreview({
      environmentId: "env-1",
      botId: "bot-1",
      workbench: { localEnvironmentId: "env-1" } as unknown as EnvironmentSession,
      desktopHost,
      openPreview: { mutate },
    }),
  );
  return { result, mutate };
}

const target = (asleep: boolean) => ({
  attemptId: "attempt-1",
  preview: { title: "Safari pay click", asleep },
});

afterEach(() => vi.restoreAllMocks());

test("Desktop is told which preview to open and the page never asks for a grant", () => {
  const openLivePreview = vi.fn();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { result, mutate } = setup({ openLivePreview } as unknown as DesktopHost);

  act(() => result.current.open(target(true)));

  expect(openLivePreview).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env-1",
    botId: "bot-1",
    attemptId: "attempt-1",
    title: "Safari pay click",
    wake: true,
  });
  expect(mutate).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(result.current.busyAttemptId).toBeUndefined();
});

test("the browser asks for a grant once and opens the redeem URL in a new tab", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { result, mutate } = setup();

  act(() => result.current.open(target(false)));
  act(() => result.current.open(target(false)));
  expect(mutate).toHaveBeenCalledOnce();
  expect(mutate.mock.calls[0]?.[0]).toEqual({ attemptId: "attempt-1", wake: false });
  expect(result.current.busyAttemptId).toBe("attempt-1");

  const grant = {
    ok: true,
    redeemPath: "/preview/redeem?grant=tok_secret_once",
    previewOrigin: "http://127.0.0.1:4321",
  };
  await act(async () => mutate.mock.calls[0]?.[1].onSuccess(grant));
  expect(open).toHaveBeenCalledExactlyOnceWith(
    "http://127.0.0.1:4321/preview/redeem?grant=tok_secret_once",
    "_blank",
    "noopener,noreferrer",
  );
  expect(result.current.busyAttemptId).toBeUndefined();
});
