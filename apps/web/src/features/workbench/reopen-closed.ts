import type { LayoutReceipt } from "@sigo/layout/contract";
import type { QueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { ClosedEntry } from "./closed-history.ts";
import { closedName } from "./closed-notice.tsx";
import {
  LayoutIntentUnsupported,
  layoutQuery,
  LayoutWriteOutcomeUnknown,
  mergeLayoutView,
  sendLayoutEdit,
  type LayoutView,
} from "./layout-api.ts";

export interface ReopenMessage {
  title: string;
  description: string;
}

/** Puts one closed Pane or Tab back through the Host daemon and publishes the new layout to the shared cache. */
export async function restoreClosed(
  cache: QueryClient,
  client: EnvironmentClient,
  entry: ClosedEntry,
): Promise<LayoutReceipt> {
  const query = layoutQuery(client, entry.coreId);
  const { version } = await cache.ensureQueryData(query);
  const receipt = await sendLayoutEdit(client, entry.coreId, version, {
    kind: "restore-closed",
    id: entry.id,
    closedSpace: entry.space,
    ...(entry.paneId !== undefined && { paneId: entry.paneId }),
    spaceIndex: entry.spaceIndex,
    tabIndex: entry.tabIndex,
    sharedTerminals: entry.sharedTerminals,
  });
  await cache.cancelQueries({ queryKey: query.queryKey });
  if (!client.access?.signal.aborted)
    cache.setQueryData<LayoutView>(query.queryKey, (current) =>
      mergeLayoutView(current, receipt.snapshot),
    );
  void cache.invalidateQueries({ queryKey: query.queryKey });
  return receipt;
}

/** What to tell the user after a reply; undefined when everything is back where it was, which speaks for itself. */
export function reopenedMessage(
  entry: ClosedEntry,
  { restored }: Pick<LayoutReceipt, "restored">,
): ReopenMessage | undefined {
  const name = closedName(entry);
  if (!restored)
    return {
      title: `Could not reopen ${name}`,
      description: entry.kind === "tab" ? "Everything in it has ended." : "Its program has ended.",
    };
  const left =
    restored.exited > 0
      ? `${restored.exited} ended ${restored.exited === 1 ? "terminal was" : "terminals were"} left out.`
      : undefined;
  if (restored.alreadyOpen)
    return { title: "Already open", description: `Showing ${name} where it is now.` };
  if (restored.moved)
    return {
      title: `Reopened ${name} in a new tab`,
      description: "Its original place in the layout is gone.",
    };
  return left ? { title: `Reopened ${name}`, description: left } : undefined;
}

/** Why a reopen failed, and whether trying the same entry again can ever work. */
export function reopenFailure(
  entry: ClosedEntry,
  error: unknown,
  computerName: string,
): ReopenMessage & { retry: boolean } {
  const name = closedName(entry);
  const title = `Could not reopen ${name}`;
  if (error instanceof LayoutIntentUnsupported)
    return { title, description: `Update Sigo on ${computerName} to reopen it.`, retry: true };
  if (error instanceof LayoutWriteOutcomeUnknown)
    return {
      title: `Could not confirm that ${name} reopened`,
      description: "Check the layout. Trying again is safe.",
      retry: true,
    };
  const status = error instanceof HTTPError ? error.response.status : undefined;
  if (status === 400 || status === 404)
    return { title, description: "It is no longer available.", retry: false };
  if (status === 403)
    return {
      title,
      description: `${computerName} does not allow this device to change its layout.`,
      retry: true,
    };
  return {
    title,
    description: `Could not reach ${computerName}. Try again when it is online.`,
    retry: true,
  };
}
