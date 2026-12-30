import { sha256 } from "@noble/hashes/sha2.js";
import { AddDeviceRefused } from "@sigo/access/client";
import { environmentKeyFingerprint, type AddDeviceCode } from "@sigo/access/contract";
import { AccountApi, AccountSessionExpired } from "@sigo/accounts/client";
import type { AddDeviceLoginAccount } from "@sigo/accounts/contract";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { WaitingApproval } from "../environment/join.ts";
import { redeemAddDeviceCode } from "../environment/relay.ts";
import {
  readBearer,
  readStoredBearer,
  redeemAddDeviceLogin,
  type SessionCandidate,
} from "./account-client.ts";
import type { AccountUser } from "./parked-accounts.ts";
import { loadServiceChoice } from "./service-choice.ts";

export class PairingContextChanged extends Error {
  override name = "PairingContextChanged";
}

export class PairingSessionSaveFailed extends Error {
  override name = "PairingSessionSaveFailed";
}

export class PairingComputerChanged extends Error {
  override name = "PairingComputerChanged";
  readonly computer: string;

  constructor(computer: string) {
    super("The verified Computer name changed.");
    this.computer = computer;
  }
}

const FINAL_CHECK_TIMEOUT_MS = 15_000;

export interface PairingReview {
  readonly current: { readonly account: string; readonly service: string } | undefined;
  readonly target: AddDeviceLoginAccount;
  readonly computer: string;
  readonly computerVerified: boolean;
  readonly action: "Connect" | "Sign in and connect" | "Switch account and connect";
}

export type PairingPending = (waiting: WaitingApproval & { readonly computer: string }) => void;

export type ReadyPairing = Awaited<ReturnType<ReturnType<typeof createPhonePairing>["connect"]>>;

function computerLabel(name: string): string {
  // Match Desktop's handling of control characters and the QR contract's UTF-16 length limit.
  let label = "";
  for (const character of name.replaceAll(/[\p{Cc}\p{Cf}]/gu, "")) {
    if (label.length + character.length > 64) break;
    label += character;
  }
  return label.trim() || "This computer";
}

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
        /** Whose session on this Service the scanned account takes the place of. */
        replaced: AccountUser | undefined;
        computer: string;
      }
    | undefined;
  let candidate: SessionCandidate | undefined;
  let enrollmentCancel: ((signal: AbortSignal) => Promise<void>) | undefined;
  let connection: ConfirmedConnection | undefined;
  let activated = false;
  let closed = false;
  let cancellation: Promise<boolean> | undefined;

  function checkOpen() {
    if (closed) throw new DOMException("Phone pairing closed.", "AbortError");
  }

  function revoke(abandoned: SessionCandidate) {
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

  function cancelEnrollment(cancel: NonNullable<typeof enrollmentCancel>) {
    return cancel(AbortSignal.timeout(10_000)).then(
      () => true,
      (error: unknown) =>
        error instanceof AddDeviceRefused && error.reason === "approval_cancelled",
    );
  }

  function close(): Promise<boolean> {
    if (cancellation) return cancellation;
    closed = true;
    if (enrollmentCancel) {
      cancellation = cancelEnrollment(enrollmentCancel).finally(finish);
    } else {
      finish();
      cancellation = Promise.resolve(true);
    }
    return cancellation;
  }

  async function readComputer(api: AccountApi) {
    const directory = await api.readEnvironments(signal).catch((error: unknown) => {
      if (error instanceof AccountSessionExpired) throw new AddDeviceRefused("login_rejected");
      throw error;
    });
    const computer = directory.environments.find(({ id }) => id === code.environmentId);
    if (!computer) throw new AddDeviceRefused("not_in_account");
    if ((await environmentKeyFingerprint(computer.publicKey, sha256)) !== code.fingerprint)
      throw new AddDeviceRefused("key_mismatch");
    checkOpen();
    return computer;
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
      const computer = computerLabel(reuse ? (await readComputer(api)).name : code.computer);
      reviewed = {
        target,
        currentBearer,
        serviceBearer,
        reuse,
        replaced: reuse ? undefined : session?.user,
        computer,
      };
      return {
        target,
        computer,
        computerVerified: reuse,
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
      const [session, computer] = await Promise.all([api.readSession(signal), readComputer(api)]);
      if (session?.user.id !== selection.target.id) throw new AddDeviceRefused("login_rejected");
      checkOpen();
      const verifiedLabel = computerLabel(computer.name);
      if (verifiedLabel !== selection.computer) {
        reviewed = { ...selection, computer: verifiedLabel };
        throw new PairingComputerChanged(verifiedLabel);
      }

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
            pending({ ...waiting, computer: verifiedLabel });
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
        replacementBearer: candidate?.bearer,
        replaced: selection.replaced,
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

    cancel: close,
    dispose() {
      void close();
    },
  };
}
