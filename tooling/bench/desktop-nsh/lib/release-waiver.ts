// One-time waiver of the ADR-0093 idle/recovery release gate. Every publication check reads it here.

/** The only Desktop version that may publish without Gate 10 evidence. Never widen this to a range. */
export const WAIVED_DESKTOP_IDLE_RELEASE_VERSION = "0.1.32";

export const DESKTOP_IDLE_RELEASE_WAIVER_REASON = `Desktop ${WAIVED_DESKTOP_IDLE_RELEASE_VERSION} publishes without idle/recovery evidence under the one-time waiver in ADR-0093; its idle CPU and recovery are unmeasured.`;

export function isDesktopIdleReleaseWaived(version: string): boolean {
  return version === WAIVED_DESKTOP_IDLE_RELEASE_VERSION;
}
