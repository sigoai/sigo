import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";

import type { ConnectionView, McpFrozenManifest } from "../contract.ts";
import type { BotConnectors } from "./queries.ts";
import { atStart } from "./words.ts";

/** What a server that was added by URL has now, next to what its owner allowed. */
export type ServerReading =
  | {
      readonly kind: "changed";
      readonly connection: ConnectionView;
      readonly manifest: McpFrozenManifest;
    }
  /** It has the tools that were allowed. */
  | { readonly kind: "same" }
  | { readonly kind: "failed"; readonly text: string };

/** Asks the server itself: what is stored may be out of date, or the server took its change back. */
export async function readServerTools(
  api: Pick<BotConnectors, "refreshMcp">,
  connection: ConnectionView,
): Promise<ServerReading> {
  try {
    const answer = await api.refreshMcp.mutateAsync(connection.id);
    return answer.manifest.hasDrift
      ? { kind: "changed", connection: answer.connection, manifest: answer.manifest }
      : { kind: "same" };
  } catch {
    // The person can only ask again, whatever it was.
    return {
      kind: "failed",
      text: `${connection.displayName} did not answer. Nothing was changed. Try again.`,
    };
  }
}

export type ServerAllowance =
  | { readonly kind: "allowed"; readonly connection: ConnectionView }
  /** The tools that were read are not the ones it has any more, so they have to be read again. */
  | { readonly kind: "changedMeanwhile"; readonly text: string }
  | { readonly kind: "failed"; readonly text: string };

/** Allows exactly the tools of `manifest`, which its owner has just read. */
export async function allowServerTools(
  api: Pick<BotConnectors, "approveDrift">,
  manifest: McpFrozenManifest & { readonly liveManifestHash: string },
  computerName: string,
): Promise<ServerAllowance> {
  try {
    const { connection } = await api.approveDrift.mutateAsync({
      connectionId: manifest.connectionId,
      expectedManifestHash: manifest.liveManifestHash,
    });
    return { kind: "allowed", connection };
  } catch (error) {
    return isDaemonRpcError(error) &&
      error.domainCode === DOMAIN_CODES.MANIFEST_CHANGED_DURING_REVIEW
      ? {
          kind: "changedMeanwhile",
          text: "The server changed its tools while you were reading. These are the ones it has now.",
        }
      : {
          kind: "failed",
          text: `${atStart(computerName)} could not save this. Nothing was changed. Try again.`,
        };
  }
}
