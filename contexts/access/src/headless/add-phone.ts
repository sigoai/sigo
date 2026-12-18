import type { AccountProvider } from "@sigo/accounts/contract";
import { createStore, type ManagedStore } from "@sigo/state";

import {
  addDeviceCodeSchema,
  addDeviceLink,
  type AddDeviceCodeStatus,
  type IssuedAddDeviceCode,
} from "../contract.ts";

export interface AddPhoneLogin {
  readonly service: string;
  readonly account: string;
  readonly provider?: AccountProvider | undefined;
  readonly token: string;
  readonly expiresAt: number;
}

export interface AddPhonePort {
  issueCode(): Promise<IssuedAddDeviceCode>;
  cancelCode(code: string): Promise<void>;
  codeStatus(code: string): Promise<AddDeviceCodeStatus>;
  issueLogin(): Promise<AddPhoneLogin | undefined>;
  cancelLogin(token: string): Promise<void>;
  computers(): Promise<readonly { readonly id: string; readonly name: string }[] | undefined>;
}

type Attempt =
  | { readonly kind: "idle" | "pending" | "signed_out" }
  | { readonly kind: "failed"; readonly error: unknown }
  | {
      readonly kind: "active";
      readonly link: string;
      readonly expiresAt: number;
      readonly status: AddDeviceCodeStatus | undefined;
    };

export interface AddPhoneAttemptState {
  readonly attempt: Attempt;
  start(this: void, port: AddPhonePort): Promise<void>;
  stop(this: void): Promise<void>;
  check(this: void): Promise<AddDeviceCodeStatus | undefined>;
}

interface IssuedCredentials {
  readonly port: AddPhonePort;
  readonly code: string;
  readonly login: string;
}

async function cancel(port: AddPhonePort, code?: string, login?: string): Promise<void> {
  await Promise.allSettled([
    code && Promise.resolve().then(() => port.cancelCode(code)),
    login && Promise.resolve().then(() => port.cancelLogin(login)),
  ]);
}

/** Owns one dialog's QR credentials and compensates when a superseded issuance completes. */
export function createAddPhoneAttemptStore(): ManagedStore<AddPhoneAttemptState> {
  let generation = 0;
  let current: IssuedCredentials | undefined;
  let queue = Promise.resolve();
  return createStore<AddPhoneAttemptState>((set, get) => ({
    attempt: { kind: "idle" },
    start(port) {
      const request = ++generation;
      set({ attempt: { kind: "pending" } });
      queue = queue.then(async () => {
        const previous = current;
        current = undefined;
        if (previous) await cancel(previous.port, previous.code, previous.login);
        if (request !== generation) return;
        const [issued, login, computers] = await Promise.allSettled([
          Promise.resolve().then(() => port.issueCode()),
          Promise.resolve().then(() => port.issueLogin()),
          Promise.resolve().then(() => port.computers()),
        ]);
        const addDevice = issued.status === "fulfilled" ? issued.value : undefined;
        const handoff = login.status === "fulfilled" ? login.value : undefined;
        try {
          if (request !== generation) return;
          if (issued.status === "rejected") throw issued.reason;
          if (login.status === "rejected") throw login.reason;
          if (!addDevice || !handoff) {
            set({ attempt: { kind: "signed_out" } });
            return;
          }
          const listed = computers.status === "fulfilled" ? computers.value : undefined;
          const self = listed?.find(({ id }) => id === addDevice.environmentId);
          const code = addDeviceCodeSchema.parse({
            service: handoff.service,
            environmentId: addDevice.environmentId,
            fingerprint: addDevice.fingerprint,
            code: addDevice.code,
            login: handoff.token,
            account: handoff.account.slice(0, 64),
            ...(handoff.provider && { provider: handoff.provider }),
            computer: (self?.name || addDevice.environmentName).slice(0, 64) || "Sigo",
            ...(listed && listed.length > 0 && { computers: listed.length }),
          });
          const link = addDeviceLink(code);
          current = { port, code: addDevice.code, login: handoff.token };
          set({
            attempt: {
              kind: "active",
              link,
              expiresAt: Math.min(addDevice.expiresAt, handoff.expiresAt),
              status: undefined,
            },
          });
        } catch (error) {
          set({ attempt: { kind: "failed", error } });
        } finally {
          if (!current) await cancel(port, addDevice?.code, handoff?.token);
        }
      });
      return queue;
    },
    stop() {
      generation += 1;
      const previous = current;
      current = undefined;
      set({ attempt: { kind: "idle" } });
      queue = queue.then(async () => {
        if (previous) await cancel(previous.port, previous.code, previous.login);
      });
      return queue;
    },
    async check() {
      const issued = current;
      if (!issued) return undefined;
      const status = await issued.port.codeStatus(issued.code);
      const { attempt } = get();
      if (current !== issued || attempt.kind !== "active") return undefined;
      set({ attempt: { ...attempt, status } });
      if (status.state === "redeemed") current = undefined;
      return status;
    },
  }));
}
