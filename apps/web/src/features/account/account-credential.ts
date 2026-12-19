import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { readAccountBearerToken } from "./account-api.ts";

// Shared Account credential lookup for browser Web and Desktop Web surfaces (SIGO-647, SIGO-1044):
// reads the short-lived in-memory Account JWT via the `sigo.desktop_bridge.v1` DesktopHost,
// or the browser Account Bearer token on Web.

/** Resolves the active Account Bearer token or Desktop Account JWT for `service`. */
export async function readAccountCredential(
  service: URL,
  desktopHost?: DesktopHost,
): Promise<string> {
  if (desktopHost) {
    const credential = await desktopHost.getToken({ serviceOrigin: service.origin });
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
  desktopHost?: DesktopHost,
): () => Promise<string> {
  return () => readAccountCredential(service, desktopHost);
}
