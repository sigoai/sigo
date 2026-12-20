import type { AddDeviceCode } from "@sigo/access/contract";
import { resetServiceAccountQueries } from "@sigo/accounts/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { authorizeMobileService, clearMobileService } from "../security/access-scopes.ts";
import type { OpenedComputer } from "./account-home.tsx";
import type { ReadyPairing } from "./pair-screen.tsx";
import type { useServiceChoice } from "./use-service-choice.ts";

export function usePhonePairing(
  initialCode: AddDeviceCode | undefined,
  { service, choose }: ReturnType<typeof useServiceChoice>,
  onReady: (computer: OpenedComputer, switched: boolean) => void,
) {
  const cache = useQueryClient();
  const [pending, setPending] = useState<
    { key: number; code: AddDeviceCode | undefined } | undefined
  >(initialCode ? { key: 0, code: initialCode } : undefined);
  const intent = useRef(pending);
  const generation = useRef(0);
  const committing = useRef(false);

  function show(code?: AddDeviceCode) {
    if (
      committing.current ||
      (code &&
        intent.current?.code?.service === code.service &&
        intent.current.code.code === code.code)
    )
      return;
    const next = { key: ++generation.current, code };
    intent.current = next;
    setPending(next);
  }

  function close() {
    if (committing.current) return;
    intent.current = undefined;
    setPending(undefined);
  }

  async function confirm(ready: ReadyPairing) {
    if (!pending || intent.current !== pending) return;
    committing.current = true;
    let fenced = false;
    try {
      await ready.validate();
      if (ready.replaced) {
        fenced = true;
        await clearMobileService(ready.service.origin);
        await resetServiceAccountQueries(cache, ready.service.origin);
      }
      await ready.prepareAccess();
      await ready.validate();
      await authorizeMobileService(ready.service.origin, () => {
        ready.activate((target) => service?.origin === target.origin || choose(target));
      });
      intent.current = undefined;
      setPending(undefined);
      onReady(ready.computer, ready.replaced || service?.origin !== ready.service.origin);
    } catch (error) {
      if (fenced && service?.origin === ready.service.origin) {
        const reopened = await ready
          .validate()
          .then(() => authorizeMobileService(ready.service.origin))
          .then(
            () => true,
            () => false,
          );
        if (reopened) {
          // Refresh the old shell against the reopened lease without remounting its navigation.
          const restored = { ...pending };
          intent.current = restored;
          setPending(restored);
        }
      }
      throw error;
    } finally {
      committing.current = false;
    }
  }

  return { pending, show, close, confirm, isCommitting: () => committing.current };
}
