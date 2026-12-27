import {
  DOMAIN_CODES,
  EnvironmentRequestUnsent,
  isDaemonRpcError,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import {
  completeConnectorOAuth,
  listConnectors,
  setConnectionGrant,
  type CompleteConnectorOAuthRequest,
  type ConnectionView,
  type SetConnectionGrantRequest,
} from "../client.ts";

// A write whose answer got lost may have been done all the same. The list of the computer says which.

/** Nobody knows whether the computer made the change: its reply got lost, and so did the list. */
export class ChangeUnconfirmed extends Error {
  constructor(cause: unknown) {
    super("The computer did not confirm the change.", { cause });
    this.name = "ChangeUnconfirmed";
  }
}

/** Whether the computer itself said no. Every refusal of Connectors has a code. */
function isRefusal(error: unknown): boolean {
  return isDaemonRpcError(error) && error.domainCode !== "";
}

/** Whether the request may have arrived although nothing came back. */
function mayHaveArrived(error: unknown): boolean {
  return !isRefusal(error) && !(error instanceof EnvironmentRequestUnsent);
}

/** Sets a grant. Fails with `ChangeUnconfirmed` when nothing says whether it was kept. */
export async function saveGrant(
  rpc: DaemonRpcClient,
  request: SetConnectionGrantRequest,
): Promise<void> {
  try {
    await setConnectionGrant(rpc, request);
  } catch (error) {
    if (!mayHaveArrived(error)) throw error;
    const { grants } = await listConnectors(rpc, {}).catch((unread: unknown) => {
      throw new ChangeUnconfirmed(unread);
    });
    const kept = grants.find(
      ({ botId, connectionId }) => botId === request.botId && connectionId === request.connectionId,
    );
    if ((kept?.level ?? "off") !== request.level) throw error;
  }
}

/** What a sign-in says about the connection that it repairs or makes. */
type SignedInTo =
  | { readonly reconnectConnectionId?: string | undefined }
  | { readonly serverUrl: string };

/** Pauses before the answer is sent again. A relay channel that died while the app slept fails once. */
const REPEAT_AFTER_MS = [0, 500] as const;

/**
 * Gives the computer the answer of a sign-in page, again if the call did not get through. The
 * computer takes each `state` once, so a repeat never signs in twice.
 */
export async function completeSignIn(
  rpc: DaemonRpcClient,
  signIn: SignedInTo,
  answer: CompleteConnectorOAuthRequest,
): Promise<ConnectionView> {
  async function send(repeats: number, lost: boolean): Promise<ConnectionView> {
    try {
      return (await completeConnectorOAuth(rpc, answer)).connection;
    } catch (error) {
      if (isRefusal(error)) {
        if (!lost || !isUsedState(error)) throw error;
        // The computer took the answer before, and only its reply got lost.
        const connection = await signedInConnection(rpc, signIn).catch(() => undefined);
        if (connection) return connection;
        throw new ChangeUnconfirmed(error);
      }
      // A page that was refused leaves nothing to save.
      if (answer.error !== undefined) throw error;
      const maybeTaken = lost || mayHaveArrived(error);
      const pause = REPEAT_AFTER_MS[repeats];
      if (pause === undefined) throw maybeTaken ? new ChangeUnconfirmed(error) : error;
      await new Promise((resolve) => setTimeout(resolve, pause));
      return send(repeats + 1, maybeTaken);
    }
  }
  return send(0, false);
}

function isUsedState(error: unknown): boolean {
  return isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.INVALID_OAUTH_STATE;
}

/** Undefined where the list cannot tell: a new account of a service looks like any other. */
async function signedInConnection(
  rpc: DaemonRpcClient,
  signIn: SignedInTo,
): Promise<ConnectionView | undefined> {
  const { connections } = await listConnectors(rpc, {});
  const connection = connections.find((item) =>
    "serverUrl" in signIn
      ? item.serverUrl === signIn.serverUrl
      : item.id === signIn.reconnectConnectionId,
  );
  return connection?.status === "reauth_required" ? undefined : connection;
}
