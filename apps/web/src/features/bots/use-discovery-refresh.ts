import { claimDiscoveryRefresh } from "@sigo/model-access/headless";
import { useEffect } from "react";

import {
  DESKTOP_SURFACE_VISIBILITY_EVENT,
  isDesktopSurfaceVisible,
} from "../desktop-host/surface-visibility.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useModelAccessMutations } from "./model-access-api.ts";

function useDetect(environmentId: string) {
  const key = environmentKey(computerClient(useEnvironmentContext(), environmentId).target);
  const { mutate } = useModelAccessMutations(environmentId).detectClis;
  return { key, mutate };
}

/**
 * Refresh host runtime discovery on the Bot's computer when Bot settings open (ADR-0057), so an
 * agent installed or signed in elsewhere shows up without a manual scan.
 */
export function useDiscoveryRefreshOnMount(environmentId: string): void {
  const { key, mutate } = useDetect(environmentId);
  // Not throttled and not counted against the focus throttle: opening settings always checks.
  useEffect(() => {
    mutate();
  }, [key, mutate]);
}

/**
 * Refresh discovery when the app regains focus while a Bot of this computer is open, at most once
 * per `DISCOVERY_REFRESH_INTERVAL_MS`.
 */
export function useDiscoveryRefreshOnFocus(environmentId: string, enabled: boolean): void {
  const { key, mutate } = useDetect(environmentId);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (claimDiscoveryRefresh(key)) mutate();
    };
    const onVisibility = () => {
      if (isDesktopSurfaceVisible()) refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener(DESKTOP_SURFACE_VISIBILITY_EVENT, onVisibility);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener(DESKTOP_SURFACE_VISIBILITY_EVENT, onVisibility);
    };
  }, [enabled, key, mutate]);
}
