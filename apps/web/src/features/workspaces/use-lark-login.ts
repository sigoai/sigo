import { workspaceAddressFrom } from "@sigo/workspaces/contract";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { readAccountBearerToken } from "../account/account-api.ts";
import { saveReturnPath } from "../account/account-session.ts";
import { useLastLarkAddress } from "../account/lark-address.ts";
import { larkLink } from "../account/lark-link.ts";
import {
  clearLark,
  decideLark,
  findLark,
  larkAddressFlow,
  launchLark,
  LarkProblem,
  linkVerification,
  linkWithExistingLark,
  startLark,
  unfinishedLark,
  type LarkResult,
} from "../account/lark-login.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import { signOut } from "../account/sign-out.ts";
import { resultProblem, type LarkPageProblem } from "./workspace-lark-login-copy.ts";

/** A sign-in link opened this page, so the Workspace is known and nothing is typed. */
export interface OpenedLarkLink {
  address: string;
  /** Unknown until Lark was opened once from this tab. */
  name: string | undefined;
  /** The Account that is signed in and gets linked. */
  account: string | undefined;
  /**
   * What happens without a press. `start` goes to Lark, only the first time, so that coming back does not
   * trap anyone. `link` finishes what the person asked for before they went to Lark.
   */
  next: "start" | "link" | undefined;
  /** Runs before the page leaves for Lark. */
  onLeave: () => Promise<void>;
  /** No Workspace has this address. */
  onUnavailable: () => void;
  onLinked: (workspace: string | undefined) => void;
  onUseAnotherAccount: () => void;
}

export interface LarkLoginTarget {
  service: URL;
  link?: OpenedLarkLink | undefined;
  /** The name in a sign-in link that leads nowhere. The corrected name opens as a link again. */
  unknownLink?: string | undefined;
  /** Why the sign-in page could not go to Lark by itself. */
  failed?: LarkPageProblem | undefined;
  token?: string | undefined;
  path: string;
  result: LarkResult | undefined;
}

type Action = "start" | "create" | "switch" | "existing" | "link";

/** What was typed as an address. A name no Workspace can have fails like one that nobody uses. */
function addressOrThrow(name: string): string {
  const address = workspaceAddressFrom(name);
  if (!address) throw new LarkProblem("unavailable");
  return address;
}

async function openLark(
  { service, link, unknownLink, token, path }: LarkLoginTarget,
  typed: string,
) {
  if (token) return startLark(service, token, path);
  const address = addressOrThrow(link?.address ?? typed);
  if (unknownLink !== undefined) {
    // Opening the corrected link keeps the Account of someone who is signed in.
    if (!(await findLark(service, address)).available) throw new LarkProblem("unavailable");
    clearLark(service);
    return larkLink(service, address);
  }
  const bearer = link?.account ? readAccountBearerToken(service) : undefined;
  const launch = await launchLark(service, { address }, path, bearer);
  await link?.onLeave();
  return launch;
}

/** The steps of signing in with Lark: leave for Lark, then answer what it came back with. */
export function useLarkLogin(target: LarkLoginTarget) {
  const { service, link, unknownLink, failed, token, path, result } = target;
  const remembered = useLastLarkAddress(service);
  const [previous] = useState(() => (token ? undefined : larkAddressFlow(service, link && path)));
  const [address, setAddress] = useState(
    unknownLink ?? previous?.address ?? remembered?.address ?? "",
  );
  // The problem this page opened with, until the person types or tries again.
  const [initial, setInitial] = useState(unknownLink === undefined ? failed : "unavailable");
  const [replaced, setReplaced] = useState<LarkResult>();
  const [leftFor, setLeftFor] = useState<string>();

  const current = replaced ?? result;
  const begin = useMutation({
    mutationFn: async ({ action, other = "" }: { action: Action; other?: string }) => {
      saveReturnPath(service, path);
      if (action === "existing") {
        leaveApp(await linkWithExistingLark(service, addressOrThrow(other)));
        return;
      }
      if (action === "start") {
        leaveApp(await openLark(target, address));
        return;
      }
      const pending = current && "pending" in current ? current.pending : undefined;
      if (!pending) throw new LarkProblem("expired");
      if (action === "link") {
        const response = await linkVerification(service, pending);
        if ("linked" in response) link?.onLinked(response.workspace);
        else if ("lark" in response) setReplaced(response);
        return;
      }
      const response = await decideLark(service, pending, action);
      if (!response) return;
      if ("lark" in response) {
        setReplaced(response);
        return;
      }
      // Only now: a decision that failed leaves the person signed in.
      if (action === "switch") await signOut(service);
      const home = new URL("/", pageOrigin());
      home.searchParams.set("service", service.origin);
      home.hash = new URLSearchParams({
        handoff: response.handoff,
        workspace: response.workspace,
      }).toString();
      leaveApp(home.href);
    },
    onError: (error, { action }) => {
      if (action === "start" && error instanceof LarkProblem && error.code === "unavailable")
        link?.onUnavailable();
    },
  });

  const { mutate, reset } = begin;
  const [next] = useState(() => link?.next);
  useEffect(() => {
    if (next) mutate({ action: next });
  }, [next, mutate]);
  useEffect(() => {
    // Back from Lark, the browser may show this page as it was left: about to leave.
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      reset();
      setLeftFor(unfinishedLark(service, path));
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [reset, service, path]);

  let code: LarkPageProblem | undefined = begin.isIdle ? initial : undefined;
  if (begin.isError) code = begin.error instanceof LarkProblem ? begin.error.code : "offline";
  const answer = code === "expired" ? undefined : current;
  return {
    address,
    type: (value: string) => {
      reset();
      setInitial(undefined);
      setAddress(value);
    },
    begin: (action: Action, other?: string) => mutate({ action, ...(other && { other }) }),
    pending: begin.isPending,
    opening: begin.variables?.action === "start" && (begin.isPending || begin.isSuccess),
    problem: code ?? resultProblem(result),
    choice: answer?.lark === "choice" ? answer : undefined,
    conflict: answer?.lark === "conflict" ? answer : undefined,
    mismatch: result?.lark === "mismatch" ? result : undefined,
    mobile: previous?.mobile,
    name: link?.name ?? leftFor ?? previous?.name,
    remembered: previous ? undefined : remembered?.name,
  };
}
