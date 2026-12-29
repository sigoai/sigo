import type { PendingApproval } from "@sigo/access/contract";
import { useAccountInbox as useInboxes } from "@sigo/environment/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { decideProtoOperationApproval, markProtoInbox } from "@sigo/terminals/client";
import {
  inboxEntryIdentity,
  type ExtendedInboxMarkAction,
  type InboxEntry,
  type OperationApproval,
  type OperationApprovalDecision,
} from "@sigo/terminals/contract";
import { useQueries } from "@tanstack/react-query";
import { createContext, use, useEffect, useState } from "react";

import { toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { newDevicesQuery, noticeRefreshMs } from "../devices/use-devices.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { createInboxFeed } from "./inbox-feed.ts";
import {
  accountInboxView,
  followedComputers,
  type AccountComputerInbox,
  type AccountInboxView,
} from "./inbox-view.ts";
import type { WaitingThing } from "./waiting.ts";

// The account's Inbox in the browser workbench. The shell holds it once for everything in it.

const MARK_TIMEOUT_MS = 15_000;
const DECISION_TIMEOUT_MS = 35_000;
const RENEW_CACHE_MS = 60 * 60_000;

/** Devices that wait for approval on one computer that said so. A computer that has not answered is not listed. */
interface DeviceRequests {
  readonly environmentId: string;
  readonly computer: string;
  readonly requests: readonly PendingApproval[];
  /** Devices that may open it. It does not say which ones were denied. */
  readonly trusted: readonly string[];
}

export interface AccountInbox {
  readonly inboxes: readonly AccountComputerInbox[];
  readonly view: AccountInboxView;
  readonly devices: readonly DeviceRequests[];
  readonly clientFor: (environmentId: string) => EnvironmentClient;
  /** Everything that waits for the person on every computer and in every Workspace, the longest wait first. */
  readonly waiting: readonly WaitingThing[];
  readonly now: number;
  readonly mark: (entry: InboxEntry, action: ExtendedInboxMarkAction) => void;
  readonly decide: (
    approval: OperationApproval,
    decision: OperationApprovalDecision,
  ) => Promise<OperationApproval>;
}

export const AccountInboxContext = createContext<AccountInbox | undefined>(undefined);

export function useAccountInbox(): AccountInbox {
  const inbox = use(AccountInboxContext);
  if (!inbox) throw new Error("useAccountInbox must be used inside the browser workbench.");
  return inbox;
}

function clientFor(service: URL, environmentId: string): EnvironmentClient {
  const session = resolveEnvironmentSession({ service, environmentId });
  if (!session) throw new Error("This computer is not in the account.");
  return session.client;
}

/** What the computers know. The shell adds what the Bots and the Workspaces ask. */
export type ComputerInboxes = Omit<AccountInbox, "waiting">;

/** The computers' part of the one Inbox of the account. Its owner is mounted once per account. */
export function useCreateAccountInbox({
  service,
  computers,
  trusted,
  answering,
}: {
  service: URL;
  computers: AccountEnvironments["environments"] | undefined;
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[];
  /** The computer in front, once it has answered this browser. */
  answering: string | undefined;
}): ComputerInboxes {
  const [feed] = useState(() => createInboxFeed(service));
  const now = useNow();
  const cloud = computers?.filter(({ origin }) => origin?.kind === "cloud").map(({ id }) => id);
  const followed = followedComputers(trusted, cloud, answering);
  const followedKey = [...followed].sort().join(" ");
  useEffect(() => {
    if (computers) feed.sync(computers, new Set(followedKey.split(" ")));
  }, [feed, computers, followedKey]);
  useEffect(() => {
    feed.resume();
    return () => feed.suspend();
  }, [feed]);
  useEffect(() => {
    // Opening a computer is how it is asked for approval, so an earlier refusal may be over.
    if (answering) feed.retry(answering);
  }, [feed, answering]);
  useEffect(() => {
    const timer = setInterval(() => feed.renewCache(), RENEW_CACHE_MS);
    return () => clearInterval(timer);
  }, [feed]);

  const inboxes = useInboxes(feed);
  const view = accountInboxView(inboxes, followed, now);
  const connected = inboxes
    .filter((inbox) => inbox.connected && inbox.computer.online)
    .map(({ computer }) => ({
      environmentId: computer.id,
      computer: computer.name,
    }));
  const notices = useQueries({
    queries: connected.map(({ environmentId }) => {
      const client = clientFor(service, environmentId);
      return newDevicesQuery(client, client.connectedRpc, true, noticeRefreshMs(connected.length));
    }),
  });
  const devices = connected.flatMap((item, index) => {
    const said = notices[index]?.data;
    return said?.answered ? [{ ...item, requests: said.approvals, trusted: said.trusted }] : [];
  });
  return {
    inboxes,
    view,
    devices,
    clientFor: (environmentId) => clientFor(service, environmentId),
    now,
    mark(entry, action) {
      const { connectedRpc } = clientFor(service, entry.reference.environmentId);
      void markProtoInbox(
        connectedRpc,
        inboxEntryIdentity(entry),
        action,
        AbortSignal.timeout(MARK_TIMEOUT_MS),
      ).catch(() =>
        toast.error("Could not save the change. Try again.", { description: entry.title }),
      );
    },
    decide(approval, decision) {
      const { connectedRpc } = clientFor(service, approval.terminal.environmentId);
      return decideProtoOperationApproval(
        connectedRpc,
        approval.id,
        decision,
        AbortSignal.timeout(DECISION_TIMEOUT_MS),
      );
    },
  };
}
