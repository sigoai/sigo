/** Canonical bundled origin for embedded Desktop Web surfaces (ADR-0087 §5). */
export const DESKTOP_WEB_SURFACE_ORIGIN: string = "sigo-app://web";

/** WKScriptMessageHandler name registered by the native Web surface component. */
export const DESKTOP_BRIDGE_HANDLER_NAME: string = "sigoDesktopBridge";

/** Window property exposing the injected Desktop bridge transport on the main frame. */
export const DESKTOP_BRIDGE_GLOBAL_KEY: string = "sigoDesktopBridge";

/** Default lead time before Account JWT expiry to trigger proactive background refresh (2 min). */
export const DEFAULT_TOKEN_REFRESH_LEAD_MS: number = 120_000;

/** Minimum proactive refresh delay so short-TTL tokens never spin in a tight loop. */
export const MIN_TOKEN_REFRESH_DELAY_MS: number = 50;

/** Default skew buffer when checking whether a cached in-memory Account JWT is still usable. */
export const DEFAULT_TOKEN_EXPIRY_SKEW_MS: number = 1_000;

/** Default per-request bridge timeout (ms). */
export const DEFAULT_BRIDGE_REQUEST_TIMEOUT_MS: number = 30_000;

/** Transport injected by the native Web surface host (or S4 Playwright seam) speaking protobuf bytes. */
export interface DesktopBridgeTransport {
  readonly host: "desktop";
  readonly serviceOrigin?: string | undefined;
  send(bytes: Uint8Array): void;
  subscribe(listener: (bytes: Uint8Array) => void): () => void;
}

/**
 * Computes when to proactively refresh an Account JWT before `expiresAtMs`.
 *
 * - For normal 15-minute tokens (`remaining > leadMs * 2`), refreshes `leadMs` (2 min) before expiry.
 * - For shorter-lived tokens (e.g. near expiry or short-TTL tests), refreshes at 60% of remaining TTL
 *   so renewal completes seamlessly before expiry without spinning.
 */
export function computeAccountTokenRefreshDelayMs(
  expiresAtMs: number,
  nowMs: number,
  leadMs: number = DEFAULT_TOKEN_REFRESH_LEAD_MS,
): number {
  const remaining = expiresAtMs - nowMs;
  if (remaining <= 0) return 0;
  if (remaining > leadMs * 2) {
    return Math.max(MIN_TOKEN_REFRESH_DELAY_MS, remaining - leadMs);
  }
  return Math.max(MIN_TOKEN_REFRESH_DELAY_MS, Math.floor(remaining * 0.6));
}

/** Returns true when an in-memory Account JWT can still be used without waiting for a refresh. */
export function isAccountTokenUsable(
  expiresAtMs: number,
  nowMs: number,
  skewMs: number = DEFAULT_TOKEN_EXPIRY_SKEW_MS,
): boolean {
  return expiresAtMs > 0 && expiresAtMs - nowMs > skewMs;
}
