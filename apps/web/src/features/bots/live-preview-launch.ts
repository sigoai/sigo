import type { OpenLivePreviewResponse } from "@sigo/bots/contract";
import { environmentPreviewPath } from "@sigo/cloud-environments/contract";

import type { EnvironmentSession } from "../environment/environment-context.ts";
import type { DesktopWorkbench } from "../host/host-bridge.ts";

/**
 * Resolve the reachable authenticated Live Preview redeem URL for either:
 * - Local computer (`via === "local"`): Host daemon's dedicated isolated loopback origin (`http://127.0.0.1:<previewPort>/preview/redeem?grant=...`).
 * - Remote/Cloud computer (`via === "relay"`): Relay's proxied preview endpoint
 *   (`<relay>/v1/environments/<envId>/preview/redeem?grant=...`) on the Relay origin from Service discovery (ADR-0040),
 *   never on the Service origin that holds Account endpoints.
 */
export async function resolveAuthenticatedPreviewRedeemUrl(options: {
  readonly grant: Extract<OpenLivePreviewResponse, { readonly ok: true }>;
  readonly environmentId?: string | undefined;
  readonly workbench?: Pick<EnvironmentSession, "localEnvironmentId" | "relayAccount"> | undefined;
}): Promise<string> {
  const { grant, environmentId, workbench } = options;
  const isLocal = environmentId !== undefined && workbench?.localEnvironmentId === environmentId;

  if (!isLocal && environmentId && workbench?.relayAccount) {
    const path = environmentPreviewPath(environmentId, grant.redeemPath);
    return new URL(path, await workbench.relayAccount.relay()).href;
  }

  if (grant.previewOrigin) {
    return new URL(grant.redeemPath, grant.previewOrigin).href;
  }

  return grant.redeemPath;
}

/**
 * Open an authenticated Live Preview using the platform's credential handoff (Decision 0050):
 * - Desktop: opens a separate isolated BrowserWindow via the Electron host bridge. It needs the absolute
 *   redeem URL from Host daemon or Relay; there is no other local origin to fall back to (ADR-0083).
 * - Web: opens a new browser tab to either Host daemon's isolated loopback origin (local) or
 *   Relay's proxied `/v1/environments/:id/preview/redeem?grant=...` endpoint (remote/cloud).
 */
export async function launchAuthenticatedPreview(options: {
  readonly bridge: DesktopWorkbench | undefined;
  readonly grant: Extract<OpenLivePreviewResponse, { readonly ok: true }>;
  readonly environmentId?: string | undefined;
  readonly workbench?: EnvironmentSession | undefined;
}): Promise<void> {
  const redeemUrl = await resolveAuthenticatedPreviewRedeemUrl(options);
  if (options.bridge?.livePreview) {
    if (!URL.canParse(redeemUrl)) throw new Error("This computer returned no Live Preview origin.");
    await options.bridge.livePreview.open({ title: options.grant.title, redeemUrl });
    return;
  }
  window.open(redeemUrl, "_blank", "noopener,noreferrer");
}
