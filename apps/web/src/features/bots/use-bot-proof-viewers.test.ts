import type { BotDeliveryProof } from "@sigo/bots/contract";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import { useBotProofViewers } from "./use-bot-proof-viewers.ts";

const proof = {
  id: "proof-1",
  title: "Pay page",
  preview: { state: "ready", title: "Safari pay click" },
} as unknown as BotDeliveryProof;

function setup(desktopHost?: DesktopHost) {
  const mutate = vi.fn();
  const { result } = renderHook(() =>
    useBotProofViewers({
      environmentId: "env-1",
      botId: "bot-1",
      workbench: { localEnvironmentId: "env-1" } as unknown as EnvironmentSession,
      desktopHost,
      conversation: { fetchProofDiff: vi.fn(), openPreview: { mutate } } as never,
      proofs: [proof],
    }),
  );
  return { result, mutate };
}

afterEach(() => vi.restoreAllMocks());

test("Desktop is told which preview to open and the page never asks for a grant", () => {
  const openLivePreview = vi.fn();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { result, mutate } = setup({ openLivePreview } as unknown as DesktopHost);

  act(() => result.current.handleOpenLivePreview("proof-1", true));

  expect(openLivePreview).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env-1",
    botId: "bot-1",
    proofId: "proof-1",
    title: "Safari pay click",
    wake: true,
  });
  expect(mutate).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(result.current.previewBusyProofId).toBeNull();
});

test("the browser asks for a grant and opens the redeem URL in a new tab", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { result, mutate } = setup();

  act(() => result.current.handleOpenLivePreview("proof-1", false));
  expect(mutate).toHaveBeenCalledOnce();
  expect(mutate.mock.calls[0]?.[0]).toEqual({ proofId: "proof-1", wake: false });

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
});
