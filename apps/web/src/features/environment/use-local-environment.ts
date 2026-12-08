import {
  COMPANION_STATUS_PATH,
  companionStatusSchema,
  CORE_LOG_PATH,
  CORE_SELECT_PATH,
  CORE_STATE_PATH,
  coreLogEntrySchema,
  coreLogSchema,
  coreSelectReplySchema,
  coreStateSchema,
  type CoreLogEntry,
} from "@sigo/environment/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { use } from "react";
import { z } from "zod";

import { reloadPage } from "../account/page-location.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { WorkbenchContext } from "../workbench/workbench-context.ts";
import { computerClient, type EnvironmentClient } from "./environment-api.ts";

// Local Environment runtime status (SIGO-165, ADR-0014): core selection, connection log, and Companion status.
// All use the local Companion's Local owner API: desktop forwards via protocol and local browser uses same-origin `/api`
// with a shared implementation. Unavailable without a local environment connection (hosted Web), so queries stay disabled.

/**
 * Local owner API for the local Companion: returns the local Companion when a local environment connection exists
 * (desktop or local browser), or undefined on hosted Web or outside the workbench/settings (computer comes from
 * WorkbenchContext). Shared by local runtime status, device management, and "Add phone".
 */
export function useLocalClient(): EnvironmentClient | undefined {
  const workbench = use(WorkbenchContext);
  const localEnvironmentId = workbench?.localEnvironmentId;
  return workbench && localEnvironmentId !== undefined
    ? computerClient(workbench, localEnvironmentId)
    : undefined;
}

/** Retrieves the local client inside queries and mutations; throws if no local environment connection exists (caller queries should be disabled in that case). */
export function requireLocalClient(client: EnvironmentClient | undefined): EnvironmentClient {
  if (!client) throw new Error("No local environment connection.");
  return client;
}

async function post(client: EnvironmentClient | undefined, path: string, signal?: AbortSignal) {
  const reply: unknown = await requireLocalClient(client)
    .api.post(path, { json: {}, ...(signal && { signal }) })
    .json();
  return reply;
}

/** Local runtime status views (final segment of the query key). */
type LocalView = "core" | "core-log" | "companion";

function localKey(client: EnvironmentClient | undefined, view: LocalView) {
  return ["local-environment", client?.target.environmentId, view] as const;
}

/** Current core source and local candidates (used by "Change" and "Switch socket"). */
export function useLocalCore() {
  const client = useLocalClient();
  return useQuery({
    queryKey: localKey(client, "core"),
    queryFn: async ({ signal }) =>
      coreStateSchema.parse(await post(client, CORE_STATE_PATH, signal)),
    enabled: Boolean(client),
    retry: false,
  });
}

/**
 * Saves core selection. Once selected, Companion switches to the new core and closes the stream to the old core, so
 * reload the page to restart the workbench on the new core. On explicit / not_found, stay in the dialog and refetch candidates.
 */
export function useSelectCore() {
  const client = useLocalClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (socket: string) => {
      const reply = await requireLocalClient(client)
        .api.post(CORE_SELECT_PATH, { json: { socket } })
        .json();
      return coreSelectReplySchema.parse(reply).outcome;
    },
    onSuccess: (outcome) => {
      if (outcome === "selected") reloadPage();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: localKey(client, "core") }),
  });
}

const processLogSchema = z.array(coreLogEntrySchema);

/** Merges Companion `/api/core/log` and desktop main-process (Companion/TerminalHost) diagnostic logs in ascending timestamp order. */
export function mergeDiagnosticLogs(
  companionEntries: readonly CoreLogEntry[],
  processEntries: readonly CoreLogEntry[],
): CoreLogEntry[] {
  if (!processEntries.length) return [...companionEntries];
  if (!companionEntries.length) return [...processEntries];
  return [...companionEntries, ...processEntries].sort((a, b) => a.at - b.at);
}

/** Connection log: fetched when the dialog opens and polled every second while open to follow reconnect progress; desktop also merges Companion/TerminalHost main-process logs. */
export function useCoreLog(open: boolean) {
  const client = useLocalClient();
  const bridge = useDesktopBridge();
  const readProcessLog = bridge?.processLog;
  return useQuery({
    queryKey: localKey(client, "core-log"),
    queryFn: async ({ signal }) => {
      const [companionResult, processResult] = await Promise.allSettled([
        client
          ? post(client, CORE_LOG_PATH, signal).then((body) => coreLogSchema.parse(body).entries)
          : Promise.resolve<CoreLogEntry[]>([]),
        readProcessLog
          ? readProcessLog().then((raw) => {
              const parsed = processLogSchema.safeParse(raw);
              return parsed.success ? parsed.data : [];
            })
          : Promise.resolve<CoreLogEntry[]>([]),
      ]);
      const companionEntries = companionResult.status === "fulfilled" ? companionResult.value : [];
      const processEntries = processResult.status === "fulfilled" ? processResult.value : [];
      // Still show exit/restart diagnostic logs from the desktop main process when Companion is unreachable; only error if both fail.
      if (companionResult.status === "rejected" && processEntries.length === 0) {
        throw companionResult.reason;
      }
      return mergeDiagnosticLogs(companionEntries, processEntries);
    },
    enabled: open && Boolean(client || readProcessLog),
    retry: false,
    gcTime: 0,
    refetchInterval: 1_000,
  });
}

/** Who is running the Companion serving this computer; errors when unreadable (restarting or stopped). */
export function useCompanionStatus() {
  const client = useLocalClient();
  return useQuery({
    queryKey: localKey(client, "companion"),
    queryFn: async ({ signal }) =>
      companionStatusSchema.parse(await post(client, COMPANION_STATUS_PATH, signal)),
    enabled: Boolean(client),
    retry: false,
  });
}
