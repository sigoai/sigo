import type { AddDeviceCode } from "@sigo/access/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import {
  authorizeMobileService,
  commitMobileServiceReplacement,
  mobileServiceCloseRevision,
  ServiceReplacementInterrupted,
} from "../security/access-scopes.ts";
import { readStoredCookie } from "./account-client.ts";
import type { OpenedComputer } from "./account-home.tsx";
import {
  PairingContextChanged,
  PairingSessionSaveFailed,
  type ReadyPairing,
} from "./add-device.ts";
import { parkAccount } from "./parked-accounts.ts";
import { loadServiceChoice } from "./service-choice.ts";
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
  const replacement = useRef<{ ready: ReadyPairing; finish: () => Promise<void> } | undefined>(
    undefined,
  );

  function show(code?: AddDeviceCode) {
    if (
      committing.current ||
      (code &&
        intent.current?.code?.service === code.service &&
        intent.current.code.code === code.code)
    )
      return;
    const next = { key: ++generation.current, code };
    replacement.current = undefined;
    intent.current = next;
    setPending(next);
  }

  function close() {
    if (committing.current) return;
    replacement.current = undefined;
    intent.current = undefined;
    setPending(undefined);
  }

  async function confirm(ready: ReadyPairing) {
    if (!pending || intent.current !== pending) return;
    committing.current = true;
    const origin = ready.service.origin;
    const targetRevision = mobileServiceCloseRevision(origin);
    const currentRevision = service && mobileServiceCloseRevision(service.origin);
    const activate = () => {
      if (
        mobileServiceCloseRevision(origin) !== targetRevision ||
        (service && mobileServiceCloseRevision(service.origin) !== currentRevision)
      )
        throw new PairingContextChanged();
      ready.activate((target) => service?.origin === target.origin || choose(target));
    };
    try {
      if (!replacement.current) {
        await ready.validate();
        await ready.prepareAccess();
        await ready.validate();
        try {
          if (ready.replacementBearer) {
            // The scanned computer belongs to another account; the one in use stays signed in (decision 0243).
            const cookie = ready.replaced && readStoredCookie(ready.service);
            if (ready.replaced && cookie)
              await parkAccount(ready.service, ready.replaced, cookie, ready.computer.id);
            const finish = commitMobileServiceReplacement(
              origin,
              ready.replacementBearer,
              activate,
            );
            replacement.current = { ready, finish };
          } else {
            await authorizeMobileService(origin, activate);
            // A closed Service left the session cached as signed out, and it never goes stale.
            void cache.invalidateQueries({
              queryKey: accountQueryKeys.session(origin),
              exact: true,
            });
          }
        } catch (error) {
          if (error instanceof PairingContextChanged) throw error;
          throw new PairingSessionSaveFailed();
        }
      }
      if (replacement.current) {
        if (replacement.current.ready !== ready) throw new PairingContextChanged();
        try {
          await replacement.current.finish();
        } catch (error) {
          if (error instanceof ServiceReplacementInterrupted) throw new PairingContextChanged();
          throw error;
        }
        replacement.current = undefined;
        void cache.resetQueries({ queryKey: accountQueryKeys.session(origin), exact: true });
      }
      if (
        loadServiceChoice()?.origin !== origin ||
        mobileServiceCloseRevision(origin) !== targetRevision
      )
        throw new PairingContextChanged();
      intent.current = undefined;
      setPending(undefined);
      onReady(ready.computer, !!ready.replacementBearer || service?.origin !== origin);
    } finally {
      committing.current = false;
    }
  }

  return { pending, show, close, confirm, committed: () => replacement.current?.ready };
}
