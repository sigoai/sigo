import { z } from "zod";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { readAccountBearerToken } from "./account-api.ts";

// Shared Account credential lookup for Web, Desktop host surfaces, and Electron Desktop (SIGO-647, SIGO-1044):
// reads the short-lived in-memory Account JWT via the `sigo.desktop_bridge.v1` DesktopHost, or via
// `bridge.relay.credential()` on Electron, or the browser Account Bearer token on Web.

const desktopCredentialSchema = z.union([z.string().min(1), z.null()]);

/** Resolves the active Account Bearer token or Desktop Account JWT for `service`. */
export async function readAccountCredential(
  service: URL,
  bridge: DesktopWorkbench | undefined,
  desktopHost?: DesktopHost,
): Promise<string> {
  if (desktopHost) {
    const credential = await desktopHost.getToken({ serviceOrigin: service.origin });
    if (!credential) throw new Error("Account session is signed out.");
    return credential;
  }
  if (bridge) {
    const credential = desktopCredentialSchema.parse(await bridge.relay.credential());
    if (!credential) throw new Error("Account session is signed out.");
    return credential;
  }
  const token = readAccountBearerToken(service);
  if (!token) throw new Error("Account session is signed out.");
  return token;
}

/** Creates a reusable async token provider function for Workspace sync, CollabRoom, and Task APIs. */
export function createAccountTokenProvider(
  service: URL,
  bridge: DesktopWorkbench | undefined,
  desktopHost?: DesktopHost,
): () => Promise<string> {
  return () => readAccountCredential(service, bridge, desktopHost);
}
