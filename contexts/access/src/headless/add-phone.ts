import type { AccountProvider } from "@sigo/accounts/contract";
import { createStore, type ManagedStore } from "@sigo/state";

import {
  addDeviceCodeSchema,
  addDeviceLink,
  issuedTicketSchema,
  ticketStatusSchema,
  type TicketStatus,
} from "../contract.ts";

export interface AddPhoneLogin {
  readonly service: string;
  readonly account: string;
  readonly provider?: AccountProvider | undefined;
  readonly token: string;
  readonly expiresAt: number;
}

export interface AddPhonePort {
  issueTicket(): Promise<unknown>;
  cancelTicket(ticket: string): Promise<unknown>;
  ticketStatus(ticket: string): Promise<unknown>;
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
      readonly status: TicketStatus | undefined;
    };

export interface AddPhoneAttemptState {
  readonly attempt: Attempt;
  start(this: void, port: AddPhonePort): Promise<void>;
  stop(this: void): Promise<void>;
  check(this: void): Promise<TicketStatus | undefined>;
}

interface IssuedCredentials {
  readonly port: AddPhonePort;
  readonly ticket: string;
  readonly login: string;
}

async function cancel(port: AddPhonePort, ticket?: string, login?: string): Promise<void> {
  await Promise.allSettled([
    ticket && Promise.resolve().then(() => port.cancelTicket(ticket)),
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
        if (previous) await cancel(previous.port, previous.ticket, previous.login);
        if (request !== generation) return;
        const [issued, login, computers] = await Promise.allSettled([
          Promise.resolve().then(async () => issuedTicketSchema.parse(await port.issueTicket())),
          Promise.resolve().then(() => port.issueLogin()),
          Promise.resolve().then(() => port.computers()),
        ]);
        const ticket = issued.status === "fulfilled" ? issued.value : undefined;
        const handoff = login.status === "fulfilled" ? login.value : undefined;
        try {
          if (request !== generation) return;
          if (issued.status === "rejected") throw issued.reason;
          if (login.status === "rejected") throw login.reason;
          if (!ticket || !handoff) {
            set({ attempt: { kind: "signed_out" } });
            return;
          }
          const listed = computers.status === "fulfilled" ? computers.value : undefined;
          const self = listed?.find(({ id }) => id === ticket.environmentId);
          const code = addDeviceCodeSchema.parse({
            service: handoff.service,
            environmentId: ticket.environmentId,
            fingerprint: ticket.fingerprint,
            ticket: ticket.ticket,
            login: handoff.token,
            account: handoff.account.slice(0, 64),
            ...(handoff.provider && { provider: handoff.provider }),
            computer: (self?.name || ticket.computer).slice(0, 64) || "Sigo",
            ...(listed && listed.length > 0 && { computers: listed.length }),
          });
          const link = addDeviceLink(code);
          current = { port, ticket: ticket.ticket, login: handoff.token };
          set({
            attempt: {
              kind: "active",
              link,
              expiresAt: Math.min(ticket.expiresAt, handoff.expiresAt),
              status: undefined,
            },
          });
        } catch (error) {
          set({ attempt: { kind: "failed", error } });
        } finally {
          if (!current) await cancel(port, ticket?.ticket, handoff?.token);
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
        if (previous) await cancel(previous.port, previous.ticket, previous.login);
      });
      return queue;
    },
    async check() {
      const issued = current;
      if (!issued) return undefined;
      const status = ticketStatusSchema.parse(await issued.port.ticketStatus(issued.ticket));
      const { attempt } = get();
      if (current !== issued || attempt.kind !== "active") return undefined;
      set({ attempt: { ...attempt, status } });
      if (status.state === "redeemed") current = undefined;
      return status;
    },
  }));
}
