import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import type { EnvironmentClient } from "../environment/environment-client.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";

const RETRY_MS = 3_000;

/** Computers that did not trust this browser when the shell opened them by itself. It does not do that again. */
const refused = createStore((): ReadonlySet<string> => new Set());

function setRefused(environmentId: string, value: boolean): void {
  if (refused.getState().has(environmentId) === value) return;
  const next = new Set(refused.getState());
  if (value) next.add(environmentId);
  else next.delete(environmentId);
  refused.setState(next, true);
}

export function useRefusedComputers(): ReadonlySet<string> {
  return useStore(refused, (ids) => ids);
}

/** Tells once whether the computer lets this browser in, for as long as nobody can say. */
async function followTrust(
  client: EnvironmentClient,
  signal: AbortSignal,
  told: (trusted: boolean) => void,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const channel = await client.channel();
      if (signal.aborted) return;
      const stop = channel.followStatus(({ status, failure }) => {
        if (status === "live") told(true);
        else if (status === "pending-approval" || failure === "revoked") told(false);
      });
      signal.addEventListener("abort", stop, { once: true });
      return;
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof RemoteAccessRefused) {
        told(false);
        return;
      }
      // The page says that the account service cannot be reached.
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

/**
 * Keeps the computer of the page connected. Opening a computer is what may ask it for approval (ADR-0098), and only a
 * person may do that. So one that the shell opened by itself is asked for nothing until it has let this browser in,
 * and is left when it does not.
 */
export function useComputerInFront(
  client: EnvironmentClient,
  /** Another page lies over the computer, so it is not in front. */
  covered: boolean,
): void {
  const { environmentId } = client.target;
  const navigate = useNavigate();
  const unasked = useLocation({ select: ({ state }) => state.unasked });
  /** Opened by the shell, and not in yet. The page may change its own address meanwhile, so the address does not tell. */
  const [quiet, setQuiet] = useState<string>();
  const [entered, setEntered] = useState<string>();
  if (unasked && quiet !== environmentId && entered !== environmentId) setQuiet(environmentId);
  else if (quiet !== undefined && quiet !== environmentId) setQuiet(undefined);
  const byItself = quiet === environmentId;

  // Before the subscriptions of this page start, so that they use the same connection.
  useLayoutEffect(() => {
    if (covered) return undefined;
    if (byItself) return client.retainCalls?.();
    setRefused(environmentId, false);
    return client.retainRoute?.();
  }, [client, environmentId, covered, byItself]);

  const onTrust = useEffectEvent((trusted: boolean) => {
    if (trusted) {
      setEntered(environmentId);
      setQuiet(undefined);
      return;
    }
    setRefused(environmentId, true);
    void navigate({ to: unasked ?? "/computers", search: {}, replace: true });
  });
  useEffect(() => {
    if (!byItself || covered) return;
    const following = new AbortController();
    void followTrust(client, following.signal, (trusted) => onTrust(trusted));
    return () => following.abort();
  }, [client, byItself, covered]);
}
