import type { PendingApproval } from "@sigo/access/contract";
import { useAccountInbox as useInboxes } from "@sigo/environment/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { useStore } from "@sigo/state/react";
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
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { newDevicesQuery } from "../devices/use-devices.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { createHeldAnswers, UNDO_MS, type HeldAnswers } from "./held-answers.ts";
import { sendAnswer } from "./inbox-calls.ts";
import { createInboxFeed } from "./inbox-feed.ts";
import {
  accountInboxView,
  type AccountComputerInbox,
  type AccountInboxView,
} from "./inbox-view.ts";

// The account's Inbox in the browser workbench. The shell holds it once; the sidebar and the first
// page read the same one.

const MARK_TIMEOUT_MS = 15_000;
const DECISION_TIMEOUT_MS = 35_000;

/** Devices that wait for approval on one computer. */
interface DeviceRequests {
  readonly environmentId: string;
  readonly computer: string;
  readonly client: EnvironmentClient;
  readonly requests: readonly PendingApproval[];
}

export interface AccountInbox {
  readonly inboxes: readonly AccountComputerInbox[];
  readonly view: AccountInboxView;
  readonly devices: readonly DeviceRequests[];
  readonly answers: HeldAnswers;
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

function createInbox(service: URL) {
  const feed = createInboxFeed(service);
  const answers = createHeldAnswers({
    async send({ request, key }) {
      const { environmentId } = request.reference;
      const { connectedRpc } = clientFor(service, environmentId);
      return sendAnswer(connectedRpc, request, key, () => feed.connectionToken(environmentId));
    },
    onHeld(id, { text, whose }) {
      toast(`Answered "${text}"`, {
        id,
        description: `${whose}. Sent after ${UNDO_MS / 1_000} seconds.`,
        duration: Number.POSITIVE_INFINITY,
        dismissible: false,
        closeButton: false,
        action: { label: "Undo", onClick: () => void answers.undo(id) },
      });
    },
    onSettled(id, { whose }, problem) {
      toast.dismiss(id);
      if (problem) toast.error(problem, { description: whose });
    },
  });
  return { feed, answers };
}

/**
 * Computers to follow: those that trust this browser, and the one in front once it has answered. A
 * cloud computer runs only while something is connected, so it is followed once it was opened.
 */
function useFollowed(
  trusted: readonly string[],
  visited: readonly string[],
  answering: string | undefined,
): ReadonlySet<string> {
  const usage = useCloudUsage();
  const cloud = usage.data?.environments.map(({ environmentId }) => environmentId);
  const known = cloud !== undefined || usage.isError || !usage.signedIn;
  const follow = trusted.filter(
    (id) => visited.includes(id) || (known && !(cloud ?? []).includes(id)),
  );
  return new Set(answering ? [...follow, answering] : follow);
}

/** `⌘Z` takes back the last answer, and leaving the page while one is held asks first. */
function useHeldAnswerGuards(answers: HeldAnswers) {
  const holding = useStore(answers.store, ({ unsent }) => unsent.size > 0);
  useEffect(() => {
    if (!holding) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "z" || event.shiftKey || !(event.metaKey || event.ctrlKey))
        return;
      const { target } = event;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select"))
      )
        return;
      if (answers.undo()) event.preventDefault();
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [answers, holding]);
  useEffect(() => () => answers.close(), [answers]);
}

/** The one Inbox of the account, for `AccountInboxContext`. Its owner is mounted once per account. */
export function useCreateAccountInbox({
  service,
  computers,
  trusted,
  visited,
  answering,
}: {
  service: URL;
  computers: AccountEnvironments["environments"] | undefined;
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[];
  /** Computers that the person opened since this page was loaded. */
  visited: readonly string[];
  /** The computer in front, once it has answered this browser. */
  answering: string | undefined;
}): AccountInbox {
  const [{ feed, answers }] = useState(() => createInbox(service));
  const now = useNow();
  const followed = useFollowed(trusted, visited, answering);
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
  useHeldAnswerGuards(answers);

  const inboxes = useInboxes(feed);
  const view = accountInboxView(inboxes, followed, now);
  const connected = inboxes
    .filter((inbox) => inbox.connected && inbox.computer.online)
    .map(({ computer }) => ({
      environmentId: computer.id,
      computer: computer.name,
      client: clientFor(service, computer.id),
    }));
  const notices = useQueries({
    queries: connected.map(({ client }) => newDevicesQuery(client, client.connectedRpc, true)),
  });
  const devices = connected.flatMap((item, index) => {
    const requests = notices[index]?.data?.approvals ?? [];
    return requests.length > 0 ? [{ ...item, requests }] : [];
  });
  return {
    inboxes,
    view,
    devices,
    answers,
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
