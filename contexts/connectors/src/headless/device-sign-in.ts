import {
  DOMAIN_CODES,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useState } from "react";

import {
  pollConnectorDeviceSignIn,
  startConnectorDeviceSignIn,
  type ConnectionView,
  type PollConnectorDeviceSignInResponse,
  type StartConnectorDeviceSignInRequest,
} from "../client.ts";
import { invalidateConnectors } from "./queries.ts";

/** The next poll after one that did not reach the computer. */
const UNREACHABLE_RETRY_MS = 5_000;

/** The code that the owner enters, and the page for it. */
export interface DeviceCode {
  readonly userCode: string;
  readonly verificationUrl: string;
  /** How long the code works from when it was made. */
  readonly minutes: number;
}

export type DeviceSignInPhase =
  | { readonly kind: "starting" }
  /** The owner has a code, and the computer waits for the service. */
  | { readonly kind: "code"; readonly code: DeviceCode }
  | { readonly kind: "expired"; readonly code: DeviceCode }
  /** It ended without a connection, or never got a code. Nothing was changed. */
  | { readonly kind: "ended"; readonly error: Error }
  /** Connected, but the owner has not chosen yet what Sigo may see on the page of the service. */
  | { readonly kind: "choosing"; readonly connection: ConnectionView }
  | { readonly kind: "done"; readonly connection: ConnectionView };

export interface DeviceSignIn {
  readonly phase: DeviceSignInPhase;
  /** Gets a new code. The one before it connects nothing any more. */
  readonly restart: () => void;
  /** Leaves the choice for later. */
  readonly skipChoice: () => void;
}

async function getCode(rpc: DaemonRpcClient, request: StartConnectorDeviceSignInRequest) {
  const code = await startConnectorDeviceSignIn(rpc, request);
  return { ...code, minutes: Math.max(1, Math.round((code.expiresAt - Date.now()) / 60_000)) };
}

/** Whether the Host daemon ended the sign-in. Any other failure says nothing about the code. */
function isOver(error: Error | null): error is Error {
  return (
    isDaemonRpcError(error) &&
    (error.status === StatusCode.INVALID_ARGUMENT ||
      error.status === StatusCode.NOT_FOUND ||
      error.status === StatusCode.FAILED_PRECONDITION)
  );
}

/**
 * Signs in with a code while it is mounted: it gets one, then asks the computer how it goes until
 * the owner entered the code somewhere. Nobody asks after it unmounted, so nothing is connected.
 *
 * `onConnected` runs once there is nothing left to do here. A connection that waits for a choice is
 * in the list of Connectors already, so closing the step then loses nothing.
 */
export function useDeviceSignIn(
  key: string,
  rpc: DaemonRpcClient,
  request: StartConnectorDeviceSignInRequest,
  onConnected: (connection: ConnectionView) => void,
): DeviceSignIn {
  const queryClient = useQueryClient();
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const scope = ["connectors", "device-sign-in", id, attempt] as const;
  const policy = {
    retry: false,
    networkMode: "always",
    staleTime: Infinity,
    gcTime: 0,
    refetchOnReconnect: false,
  } as const;

  const started = useQuery({
    ...policy,
    queryKey: queryKeys.environment(key, ...scope, "code"),
    // Not aborted: the computer would keep a code that nobody sees.
    queryFn: () => getCode(rpc, request),
    refetchOnWindowFocus: false,
  });
  const signInId = started.data?.signInId;

  const polled = useQuery({
    ...policy,
    queryKey: queryKeys.environment(key, ...scope, "poll"),
    enabled: signInId !== undefined,
    queryFn: () => pollConnectorDeviceSignIn(rpc, { signInId: signInId ?? "" }),
    // The page of the service covers this one while the owner enters the code.
    refetchIntervalInBackground: true,
    refetchInterval({ state }) {
      if (state.status === "error") return isOver(state.error) ? false : UNREACHABLE_RETRY_MS;
      return nextPollIn(state.data) ?? false;
    },
    refetchOnWindowFocus: ({ state }) =>
      nextPollIn(state.data) !== undefined && !isOver(state.error) ? "always" : false,
  });

  const done = polled.data?.status === "done" ? polled.data : undefined;
  const connectionId = done?.connection.id;
  const listed = useEffectEvent(() => void invalidateConnectors(queryClient, key));
  useEffect(() => {
    if (connectionId !== undefined) listed();
  }, [connectionId]);

  const finished = done !== undefined && done.chooseAccessRetryAfterMs === undefined;
  const connected = useEffectEvent(() => done && onConnected(done.connection));
  useEffect(() => {
    if (finished) connected();
  }, [finished]);

  return {
    phase: phaseOf(started.data, started.error, polled.error, done),
    restart: () => setAttempt((count) => count + 1),
    skipChoice: () => done && onConnected(done.connection),
  };
}

/** Undefined when nothing is left to ask. */
function nextPollIn(answer: PollConnectorDeviceSignInResponse | undefined): number | undefined {
  return answer?.status === "waiting" ? answer.retryAfterMs : answer?.chooseAccessRetryAfterMs;
}

function phaseOf(
  code: DeviceCode | undefined,
  startError: Error | null,
  pollError: Error | null,
  done: Extract<PollConnectorDeviceSignInResponse, { status: "done" }> | undefined,
): DeviceSignInPhase {
  if (done) {
    const kind = done.chooseAccessRetryAfterMs === undefined ? "done" : "choosing";
    return { kind, connection: done.connection };
  }
  if (startError) return { kind: "ended", error: startError };
  if (!code) return { kind: "starting" };
  if (!isOver(pollError)) return { kind: "code", code };
  return isDaemonRpcError(pollError) && pollError.domainCode === DOMAIN_CODES.INVALID_OAUTH_STATE
    ? { kind: "expired", code }
    : { kind: "ended", error: pollError };
}
