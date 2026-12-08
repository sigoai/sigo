import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

/**
 * Closes the dialog when a route transition completes: subscribes to router `onResolved` so forward, back, and link navigations all trigger it without touching `history`.
 * Subscribes only while the dialog is open; no-ops when there is no router context (e.g., UI component unit tests).
 */
export function useCloseDialogOnRouteChange(isOpen: boolean, onClose: (value: boolean) => void) {
  const router = useRouter({ warn: false });
  const close = useEffectEvent(() => onClose(false));
  useEffect(() => {
    if (!isOpen || !router) return;
    return router.subscribe("onResolved", ({ pathChanged, hrefChanged }) => {
      if (pathChanged || hrefChanged) close();
    });
  }, [isOpen, router]);
}
