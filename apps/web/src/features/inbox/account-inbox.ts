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
import type { useComputerKeys } from "../environment/trusted-computers.ts";
import { createInboxFeed } from "./inbox-feed.ts";
import {
  accountInboxView,
  followedComputers,
  type AccountComputerInbox,
  type AccountInboxView,
} from "./inbox-view.ts";
// The shell owns one account Inbox for the sidebar and Devices.

const MARK_TIMEOUT_MS = 15_000;
const DECISION_TIMEOUT_MS = 35_000;
const RENEW_CACHE_MS = 60 * 60_000;

/** Devices that wait for approval on one computer. */
interface DeviceRequests {
  readonly environmentId: string;
  readonly computer: string;
  readonly cloud: boolean;
  readonly requests: readonly PendingApproval[];
}

export interface AccountInbox {
  readonly inboxes: readonly AccountComputerInbox[];
  /** Listed computers with a browser key, including those still waiting for approval. */
  readonly keyed: readonly string[];
  /** Computers that answered, live or in an authorized offline copy. */
  readonly trusted: readonly string[];
  readonly keyRead: "loading" | "ready" | "failed";
  readonly view: AccountInboxView;
  readonly devices: readonly DeviceRequests[];
  readonly clientFor: (environmentId: string) => EnvironmentClient;
  /** Agents, operations and devices that need you. */
  readonly needsYou: number;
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

/** The one Inbox of the account, for `AccountInboxContext`. Its owner is mounted once per account. */
export function useCreateAccountInbox({
  service,
  computers,
  keys,
  answering,
}: {
  service: URL;
  computers: AccountEnvironments["environments"] | undefined;
  keys: ReturnType<typeof useComputerKeys>;
  /** The computer in front, once it has answered this browser. */
  answering: string | undefined;
}): AccountInbox {
  const [feed] = useState(() => createInboxFeed(service));
  const now = useNow();
  const cloud = computers?.filter(({ origin }) => origin?.kind === "cloud").map(({ id }) => id);
  const keyed = (computers ?? []).flatMap(({ id }) => (keys.data?.keys.includes(id) ? [id] : []));
  const followed = followedComputers(keyed, cloud, answering);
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
  const trusted = inboxes.flatMap(({ computer: { id }, connected, refused, inbox }) =>
    !refused && (connected || (keyed.includes(id) && (inbox || keys.data?.seen.includes(id))))
      ? [id]
      : [],
  );
  const view = accountInboxView(inboxes, followed, now);
  const connected = inboxes
    .filter((inbox) => inbox.connected && inbox.computer.online)
    .map(({ computer }) => ({
      environmentId: computer.id,
      computer: computer.name,
      cloud: cloud?.includes(computer.id) ?? false,
    }));
  const notices = useQueries({
    queries: connected.map(({ environmentId }) => {
      const client = clientFor(service, environmentId);
      return newDevicesQuery(client, client.connectedRpc, true, noticeRefreshMs(connected.length));
    }),
  });
  const devices = connected.flatMap((item, index) => {
    const requests = notices[index]?.data?.approvals ?? [];
    return requests.length > 0 ? [{ ...item, requests }] : [];
  });
  return {
    inboxes,
    keyed,
    trusted,
    keyRead: keys.data ? "ready" : keys.isError ? "failed" : "loading",
    view,
    devices,
    clientFor: (environmentId) => clientFor(service, environmentId),
    needsYou: view.needsYou + devices.reduce((sum, { requests }) => sum + requests.length, 0),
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
