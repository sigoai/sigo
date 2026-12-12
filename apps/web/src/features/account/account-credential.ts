import { z } from "zod";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { readAccountBearerToken } from "./account-api.ts";

// Shared Account credential lookup for Web and Desktop (SIGO-647):
// reads the short-lived Desktop Account JWT via `bridge.relay.credential()` on Desktop,
// or the browser Account Bearer token on Web.

const desktopCredentialSchema = z.union([z.string().min(1), z.null()]);

/** Resolves the active Account Bearer token or Desktop Account JWT for `service`. */
export async function readAccountCredential(
  service: URL,
  bridge: DesktopWorkbench | undefined,
): Promise<string> {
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
): () => Promise<string> {
  return () => readAccountCredential(service, bridge);
}
