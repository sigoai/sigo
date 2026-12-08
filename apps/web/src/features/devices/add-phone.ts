import {
  addDeviceCodeSchema,
  addDeviceLink,
  issuedTicketSchema,
  OWNER_ACCESS_PATHS,
  ticketStatusSchema,
  type TicketStatus,
} from "@sigo/access/contract";
import { accountProviderSchema, type AccountProvider } from "@sigo/accounts/contract";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { use } from "react";
import { z } from "zod";

import { cancelAddDeviceLogin, issueAddDeviceLogin } from "../account/account-api.ts";
import { accountEnvironmentsQuery, accountSessionQuery } from "../account/account-session.ts";
import { desktopEnvironmentsSchema, type DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { requireLocalClient, useLocalClient } from "../environment/use-local-environment.ts";
import { WorkbenchContext } from "../workbench/workbench-context.ts";
import { useRefreshOwnerDevices } from "./owner-devices.ts";

// "Add phone" (DeskAddPhone board): QR code = local environment-signed AddDeviceTicket (requested by the
// Local owner via Companion API) + one-time login handoff credential signed by the Account Service.
// Whichever side holds the Account session signs the handoff: main process (Host) on Desktop, or this
// page in the local browser. Only one code is active at a time: issuing a new code or closing the dialog
// cancels the previous ticket and login credential.

/** Account portion embedded in the QR code: one-time login handoff token with Service and Account display name. */
export const addPhoneLoginSchema = z.object({
  service: z.string(),
  account: z.string(),
  provider: accountProviderSchema.optional(),
  token: z.string(),
  expiresAt: z.number().int(),
});
export type AddPhoneLogin = z.infer<typeof addPhoneLoginSchema>;

/** Signer of login handoff tokens and Account info shown in the dialog. */
export interface AddPhoneAccount {
  display: { name: string; email: string; provider: AccountProvider | undefined; server: string };
  /** Issues a login handoff token; returns undefined when unavailable (e.g., session expired). */
  issueLogin(): Promise<AddPhoneLogin | undefined>;
  cancelLogin(token: string): Promise<void>;
  /** Computers on the Account ("N computers on account" and this computer's Account name); undefined if unreadable. */
  computers(): Promise<{ id: string; name: string }[] | undefined>;
}

/** Whether a code can be issued: signed out, this computer not linked to the Account, or ready. */
export type AddPhoneAccountState =
  | { kind: "pending" }
  | { kind: "signed_out" }
  | { kind: "unlinked" }
  | { kind: "ready"; account: AddPhoneAccount };

/** QR code shown in the window: link and expiration timestamp in ms (earlier of ticket and login credential). */
export type AddPhoneCode = { link: string; expiresAt: number } | { unavailable: "signed_out" };

function desktopAccount(
  desktop: DesktopWorkbench,
  state: ReturnType<typeof useDesktopAccount>["data"],
): AddPhoneAccountState {
  if (!state) return { kind: "pending" };
  if (state.kind !== "signed_in") return { kind: "signed_out" };
  if (state.link !== "linked") return { kind: "unlinked" };
  return {
    kind: "ready",
    account: {
      display: { ...state.account, provider: state.provider, server: state.server },
      async issueLogin() {
        const login = addPhoneLoginSchema
          .optional()
          .safeParse(await desktop.addDeviceLogin.issue());
        if (!login.success) throw new Error("Invalid add-device login.");
        return login.data;
      },
      cancelLogin: (token) => desktop.addDeviceLogin.cancel(token),
      async computers() {
        const environments = desktopEnvironmentsSchema.safeParse(await desktop.environments());
        return environments.success ? environments.data?.environments : undefined;
      },
    },
  };
}

/** Placeholder when no Service is selected (query stays disabled). */
const EMPTY = new URL("about:blank");

/** Account state: Desktop reads from main process; local browser reads the page session and checks this computer is in "My computers". */
export function useAddPhoneAccount(): AddPhoneAccountState {
  const desktop = useDesktopBridge();
  const workbench = use(WorkbenchContext);
  const desktopState = useDesktopAccount().data;
  const service = desktop ? undefined : workbench?.service;
  const local = workbench?.localEnvironmentId;
  const session = useQuery({ ...accountSessionQuery(service ?? EMPTY), enabled: Boolean(service) });
  const environments = useQuery({
    ...accountEnvironmentsQuery(service ?? EMPTY),
    enabled: Boolean(service && session.data),
  });
  if (desktop) return desktopAccount(desktop, desktopState);
  if (!service || local === undefined) return { kind: "signed_out" };
  if (session.isPending) return { kind: "pending" };
  const user = session.data?.user;
  if (!user) return { kind: "signed_out" };
  if (environments.isPending) return { kind: "pending" };
  if (!environments.data?.environments.some(({ id }) => id === local)) return { kind: "unlinked" };
  return {
    kind: "ready",
    account: {
      display: { name: user.name, email: user.email, provider: undefined, server: service.host },
      async issueLogin() {
        const login = await issueAddDeviceLogin(service);
        return { service: service.origin, account: user.name.trim() || user.email, ...login };
      },
      cancelLogin: (token) => cancelAddDeviceLogin(service, token),
      computers: () => Promise.resolve(environments.data?.environments),
    },
  };
}

/** An issued code: the ticket, login token, and both issuers needed for cancellation. */
interface IssuedCode {
  client: EnvironmentClient;
  account: AddPhoneAccount;
  ticket: string;
  login: string;
}

async function issueTicket(client: EnvironmentClient) {
  return issuedTicketSchema.parse(
    await client.api.post(OWNER_ACCESS_PATHS.issueTicket, { json: {} }).json(),
  );
}

/**
 * "Add phone" code per app instance (QueryClient): only one active at a time; issuing a new code or
 * closing the dialog cancels the previous one. Issuing, polling status, and canceling are called from
 * the dialog and command palette and share state via the same QueryClient.
 */
class AddPhoneCodes {
  #current: IssuedCode | undefined;

  /** Cancels the active code (best-effort: ticket and login token also expire naturally after 5 minutes). */
  async stop(): Promise<void> {
    const code = this.#current;
    this.#current = undefined;
    if (!code) return;
    await Promise.allSettled([
      code.client.api.post(OWNER_ACCESS_PATHS.cancelTicket, { json: { ticket: code.ticket } }),
      code.account.cancelLogin(code.login),
    ]);
  }

  /** Issues a new code (canceling the previous one first). If either side fails, cancels the other half that succeeded. */
  async start(client: EnvironmentClient, account: AddPhoneAccount): Promise<AddPhoneCode> {
    await this.stop();
    const [issued, login, computers] = await Promise.allSettled([
      issueTicket(client),
      account.issueLogin(),
      // Used only for "N computers on account" and computer name on the phone confirmation page; omitted if unreadable.
      account.computers(),
    ]);
    const ticket = issued.status === "fulfilled" ? issued.value : undefined;
    const handoff = login.status === "fulfilled" ? login.value : undefined;
    if (!ticket || !handoff) {
      await Promise.allSettled([
        ticket &&
          client.api.post(OWNER_ACCESS_PATHS.cancelTicket, { json: { ticket: ticket.ticket } }),
        handoff && account.cancelLogin(handoff.token),
      ]);
      if (issued.status === "rejected") throw issued.reason;
      if (login.status === "rejected") throw login.reason;
      return { unavailable: "signed_out" };
    }
    this.#current = { client, account, ticket: ticket.ticket, login: handoff.token };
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
    return {
      link: addDeviceLink(code),
      expiresAt: Math.min(ticket.expiresAt, handoff.expiresAt),
    };
  }

  /** Whether the current code has been redeemed; null when no code is active. */
  async status(): Promise<TicketStatus | null> {
    const code = this.#current;
    if (!code) return null;
    return ticketStatusSchema.parse(
      await code.client.api
        .post(OWNER_ACCESS_PATHS.ticketStatus, { json: { ticket: code.ticket } })
        .json(),
    );
  }
}

/** One instance per QueryClient (app instance); garbage-collected when the QueryClient is collected. */
const codesByQueryClient = new WeakMap<QueryClient, AddPhoneCodes>();

function addPhoneCodes(queryClient: QueryClient): AddPhoneCodes {
  let codes = codesByQueryClient.get(queryClient);
  if (!codes) {
    codes = new AddPhoneCodes();
    codesByQueryClient.set(queryClient, codes);
  }
  return codes;
}

const addPhoneKey = ["add-phone"] as const;
/** How often to poll whether the active code has been redeemed while waiting for scan. */
const ADD_PHONE_STATUS_MS = 2_000;

/**
 * QR code while the "Add phone" dialog is open: issues a code on open, refreshes when `attempt` changes
 * (expiry refresh or "Add another"), and is stopped by the caller on close. Codes are not cached or
 * retried since each is single-use.
 */
export function useAddPhoneCode(attempt: number, account: AddPhoneAccount) {
  const client = useLocalClient();
  const codes = addPhoneCodes(useQueryClient());
  return useQuery({
    queryKey: [...addPhoneKey, "code", attempt],
    queryFn: (): Promise<AddPhoneCode> => {
      return codes.start(requireLocalClient(client), account);
    },
    enabled: Boolean(client),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** Status of the active QR code: polls while waiting, stops once redeemed ("connected") or expired, and refreshes devices on redemption. */
export function useAddPhoneStatus(attempt: number, enabled: boolean) {
  const refreshDevices = useRefreshOwnerDevices();
  const codes = addPhoneCodes(useQueryClient());
  return useQuery({
    queryKey: [...addPhoneKey, "status", attempt],
    queryFn: async () => {
      const status = await codes.status();
      if (status?.state === "redeemed") refreshDevices();
      return status;
    },
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: (query) =>
      query.state.data?.state === "waiting" || query.state.data === undefined
        ? ADD_PHONE_STATUS_MS
        : false,
  });
}

/** Closes the dialog: cancels any unredeemed code. */
export function useStopAddPhone(): () => void {
  const queryClient = useQueryClient();
  return () => {
    queryClient.removeQueries({ queryKey: addPhoneKey });
    void addPhoneCodes(queryClient).stop();
  };
}
