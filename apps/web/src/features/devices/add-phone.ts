import { OWNER_ACCESS_PATHS } from "@sigo/access/contract";
import { createAddPhoneAttemptStore, type AddPhoneLogin } from "@sigo/access/headless";
import { accountProviderSchema, type AccountProvider } from "@sigo/accounts/contract";
import { useStore } from "@sigo/state/react";
import { use, useEffect, useEffectEvent, useState } from "react";
import { z } from "zod";

import { cancelAddDeviceLogin, issueAddDeviceLogin } from "../account/account-api.ts";
import {
  useBrowserAccountEnvironments,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { desktopEnvironmentsSchema, type DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { requireLocalClient, useLocalClient } from "../environment/use-local-environment.ts";
import { WorkbenchContext } from "../workbench/workbench-context.ts";
import { useRefreshOwnerDevices } from "./owner-devices.ts";

// "Add phone" (DeskAddPhone board): QR code = local environment-signed AddDeviceTicket (requested by the
// Local owner via Host daemon API) + one-time login handoff credential signed by the Account Service.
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

/** Account state: Desktop reads from main process; local browser reads the page session and checks this computer is in "My computers". */
export function useAddPhoneAccount(): AddPhoneAccountState {
  const desktop = useDesktopBridge();
  const workbench = use(WorkbenchContext);
  const desktopState = useDesktopAccount().data;
  const service = desktop ? undefined : workbench?.service;
  const local = workbench?.localEnvironmentId;
  const session = useBrowserAccountSession(service);
  const environments = useBrowserAccountEnvironments(session.data ? service : undefined);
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

/** Own the one-use ticket for the lifetime of the open, linked dialog. */
export function useAddPhoneAttempt(account: AddPhoneAccount) {
  const client = useLocalClient();
  const refreshDevices = useRefreshOwnerDevices();
  const [store] = useState(createAddPhoneAttemptStore);
  const { start, stop, check } = store.getState();
  const attempt = useStore(store, (state) => state.attempt);

  function issue() {
    const api = requireLocalClient(client).api;
    void start({
      issueTicket: () => api.post(OWNER_ACCESS_PATHS.issueTicket, { json: {} }).json(),
      cancelTicket: (ticket) => api.post(OWNER_ACCESS_PATHS.cancelTicket, { json: { ticket } }),
      ticketStatus: (ticket) =>
        api.post(OWNER_ACCESS_PATHS.ticketStatus, { json: { ticket } }).json(),
      issueLogin: () => account.issueLogin(),
      cancelLogin: (token) => account.cancelLogin(token),
      computers: () => account.computers(),
    });
  }

  const open = useEffectEvent(issue);
  useEffect(() => {
    if (client) open();
    return () => void stop();
  }, [client, account.display.server, account.display.email, stop]);

  const finish = useEffectEvent(refreshDevices);
  const expiresAt = attempt.kind === "active" ? attempt.expiresAt : undefined;
  const waiting =
    attempt.kind === "active" &&
    (attempt.status === undefined || attempt.status.state === "waiting");
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await check();
        if (stopped) return;
        if (status?.state === "redeemed") finish();
        if (status?.state !== "waiting") return;
      } catch {
        // Retain the active QR code and check again while the dialog is open.
      }
      if (!stopped) timer = setTimeout(() => void poll(), 2_000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [check, waiting, expiresAt]);

  return { attempt, issue };
}
