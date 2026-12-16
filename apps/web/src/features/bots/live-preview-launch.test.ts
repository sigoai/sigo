import { expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { RelayAccount } from "../environment/remote-connection.ts";
import {
  launchAuthenticatedPreview,
  resolveAuthenticatedPreviewRedeemUrl,
} from "./live-preview-launch.ts";

// ADR-0040: proxied Live Preview content is served from the Relay origin advertised by Service discovery, isolated from
// the Service (API) origin that holds Account endpoints.

const grant = {
  ok: true as const,
  proofId: "proof-1",
  title: "Pay page",
  state: "ready" as const,
  grantToken: "tok_secret_once",
  redeemPath: "/preview/redeem?grant=tok_secret_once",
  expiresAt: 999_999,
};

function relayAccount(relay: string): RelayAccount {
  return {
    relay: async () => new URL(relay),
    environments: async () => [],
    token: async () => "jwt",
    grant: async () => "grant",
    label: () => ({ name: "Chrome", kind: "browser" }),
  };
}

test("remote computer previews are redeemed on the discovered Relay origin", async () => {
  const url = await resolveAuthenticatedPreviewRedeemUrl({
    grant,
    environmentId: "11111111-1111-4111-8111-111111111111",
    workbench: {
      localEnvironmentId: undefined,
      relayAccount: relayAccount("https://relay.example.test"),
    },
  });
  expect(url).toBe(
    "https://relay.example.test/v1/environments/11111111-1111-4111-8111-111111111111/preview/redeem?grant=tok_secret_once",
  );
});

test("the local computer keeps Host daemon's isolated preview origin", async () => {
  const url = await resolveAuthenticatedPreviewRedeemUrl({
    grant: { ...grant, previewOrigin: "http://127.0.0.1:4321" },
    environmentId: "local-env",
    workbench: {
      localEnvironmentId: "local-env",
      relayAccount: relayAccount("https://relay.example.test"),
    },
  });
  expect(url).toBe("http://127.0.0.1:4321/preview/redeem?grant=tok_secret_once");
});

test("Desktop opens only an absolute redeem URL and never falls back to another local origin", async () => {
  const open = vi.fn(async () => {});
  const bridge = { livePreview: { open } } as unknown as DesktopWorkbench;
  await launchAuthenticatedPreview({
    bridge,
    grant: { ...grant, previewOrigin: "http://127.0.0.1:4321" },
  });
  expect(open).toHaveBeenCalledExactlyOnceWith({
    title: "Pay page",
    redeemUrl: "http://127.0.0.1:4321/preview/redeem?grant=tok_secret_once",
  });

  await expect(launchAuthenticatedPreview({ bridge, grant })).rejects.toThrow(
    "Live Preview origin",
  );
  expect(open).toHaveBeenCalledOnce();
});
