import { sha256 } from "@noble/hashes/sha2.js";
import { AddDeviceRefused } from "@sigo/access/client";
import { environmentKeyFingerprint, type AddDeviceCode } from "@sigo/access/contract";
import { AccountApi, AccountSessionExpired } from "@sigo/accounts/client";
import type { AddDeviceLoginAccount } from "@sigo/accounts/contract";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { WaitingApproval } from "../environment/join.ts";
import { redeemAddDeviceCode } from "../environment/relay.ts";
import { readBearer, readStoredBearer, redeemAddDeviceLogin } from "./account-client.ts";
import { loadServiceChoice } from "./service-choice.ts";

export class PairingContextChanged extends Error {
  override name = "PairingContextChanged";
}

const FINAL_CHECK_TIMEOUT_MS = 15_000;

type Candidate = NonNullable<Awaited<ReturnType<typeof redeemAddDeviceLogin>>>;

export interface PairingReview {
  readonly current: { readonly account: string; readonly service: string } | undefined;
  readonly target: AddDeviceLoginAccount;
  readonly action: "Connect" | "Sign in and connect" | "Switch account and connect";
}

export type PairingPending = (
  waiting: WaitingApproval,
  cancel: (signal: AbortSignal) => Promise<void>,
) => void;

type ConfirmedConnection = Awaited<ReturnType<typeof redeemAddDeviceCode>>;

/** Owns one scan, including the one-use Account login and any replacement session it creates. */
export function createPhonePairing(code: AddDeviceCode) {
  const service = new URL(code.service);
  const previousService = loadServiceChoice();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let reviewed:
    | {
        target: AddDeviceLoginAccount;
        currentBearer: string | undefined;
        serviceBearer: string | undefined;
        reuse: boolean;
      }
    | undefined;
  let candidate: Candidate | undefined;
  let enrollmentCancel: Parameters<PairingPending>[1] | undefined;
  let connection: ConfirmedConnection | undefined;
  let activated = false;
  let closed = false;

  function checkOpen() {
    if (closed) throw new DOMException("Phone pairing closed.", "AbortError");
  }

  function revoke(abandoned: Candidate) {
    const api = new AccountApi(service, { bearer: async () => abandoned.bearer });
    void api.signOut(AbortSignal.timeout(10_000)).catch(() => undefined);
  }

  async function checkContext() {
    if (!reviewed) throw new PairingContextChanged();
    const [currentBearer, serviceBearer] = await Promise.all([
      previousService && readBearer(previousService),
      readBearer(service),
    ]);
    checkOpen();
    if (
      loadServiceChoice()?.origin !== previousService?.origin ||
      currentBearer !== reviewed.currentBearer ||
      serviceBearer !== reviewed.serviceBearer
    )
      throw new PairingContextChanged();
    return reviewed;
  }

  function cancelEnrollment(cancel: Parameters<PairingPending>[1]) {
    return cancel(AbortSignal.timeout(10_000)).catch(() => undefined);
  }

  function finish() {
    lifetime.abort();
    connection?.dispose();
    if (candidate && !activated) revoke(candidate);
  }

  return {
    async review(): Promise<PairingReview> {
      const [currentBearer, serviceBearer] = await Promise.all([
        previousService && readBearer(previousService),
        readBearer(service),
      ]);
      checkOpen();
      const api = new AccountApi(service, { bearer: async () => serviceBearer });
      const [target, session, current] = await Promise.all([
        api.previewAddDeviceLogin(code.login, signal),
        api.readSession(signal),
        previousService?.origin === service.origin || !previousService
          ? undefined
          : new AccountApi(previousService, { bearer: async () => currentBearer }).readSession(
              signal,
            ),
      ]);
      checkOpen();
      if (!target) throw new AddDeviceRefused("login_rejected");
      const currentAccount = previousService?.origin === service.origin ? session : current;
      const reuse = !!serviceBearer && session?.user.id === target.id;
      reviewed = { target, currentBearer, serviceBearer, reuse };
      return {
        target,
        current:
          currentAccount && previousService
            ? { account: currentAccount.user.name, service: previousService.host }
            : undefined,
        action: currentAccount
          ? reuse && previousService?.origin === service.origin
            ? "Connect"
            : "Switch account and connect"
          : "Sign in and connect",
      };
    },

    async connect(pending: PairingPending) {
      const selection = await checkContext();
      if (!selection.reuse && !candidate) {
        const replacement = await redeemAddDeviceLogin(service, code.login);
        if (replacement && closed) revoke(replacement);
        checkOpen();
        if (!replacement) throw new AddDeviceRefused("login_rejected");
        candidate = replacement;
      }
      const bearer = selection.reuse ? selection.serviceBearer : candidate?.bearer;
      if (!bearer) throw new AddDeviceRefused("login_rejected");
      const api = new AccountApi(service, { bearer: async () => bearer });
      const [session, directory] = await Promise.all([
        api.readSession(signal),
        api.readEnvironments(signal).catch((error: unknown) => {
          if (error instanceof AccountSessionExpired) throw new AddDeviceRefused("login_rejected");
          throw error;
        }),
      ]);
      if (session?.user.id !== selection.target.id) throw new AddDeviceRefused("login_rejected");
      const computer = directory.environments.find(({ id }) => id === code.environmentId);
      if (!computer) throw new AddDeviceRefused("not_in_account");
      if ((await environmentKeyFingerprint(computer.publicKey, sha256)) !== code.fingerprint)
        throw new AddDeviceRefused("key_mismatch");
      checkOpen();

      const connected = (connection ??= await redeemAddDeviceCode(
        service,
        code.environmentId,
        computer.publicKey,
        { code: code.code, device: mobileDeviceLabel() },
        signal,
        {
          bearer,
          pending(waiting, cancel) {
            if (closed) {
              void cancelEnrollment(cancel);
              return;
            }
            enrollmentCancel = cancel;
            pending(waiting, cancel);
          },
        },
      ));
      enrollmentCancel = undefined;
      try {
        const check = AbortSignal.any([signal, AbortSignal.timeout(FINAL_CHECK_TIMEOUT_MS)]);
        const [, currentSession] = await Promise.all([
          connected.verify(check),
          api.readSession(check),
        ]);
        if (currentSession?.user.id !== selection.target.id)
          throw new AddDeviceRefused("login_rejected");
        await checkContext();
      } catch (error) {
        connected.dispose();
        connection = undefined;
        throw error;
      }

      return {
        computer: { id: connected.environmentId, name: computer.name },
        service,
        replaced: !selection.reuse,
        async validate() {
          await checkContext();
        },
        prepareAccess: () => connected.promote(),
        activate(selectService: (target: URL) => boolean) {
          checkOpen();
          if (
            loadServiceChoice()?.origin !== previousService?.origin ||
            (previousService && readStoredBearer(previousService)) !== selection.currentBearer ||
            readStoredBearer(service) !== selection.serviceBearer
          )
            throw new PairingContextChanged();
          if (candidate) candidate.activate(() => selectService(service));
          else if (!selectService(service))
            throw new Error("Could not save the Service selection.");
          activated = true;
        },
      };
    },

    dispose() {
      if (closed) return;
      closed = true;
      // Let the pending request cancel over its live channel before shutting down that channel.
      if (enrollmentCancel) void cancelEnrollment(enrollmentCancel).then(finish);
      else finish();
    },
  };
}
