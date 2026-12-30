import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  SettingsGroup,
  SettingsRow,
  Switch,
} from "../../ui/index.ts";
import { readAccountBearerToken } from "../account/account-api.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope, useAccountTransport } from "../account/account-transport.ts";
import { clearLark, launchLark, linkVerification, larkResult } from "../account/lark-login.ts";
import { leaveApp, openBeside } from "../account/page-location.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { startCompanyLark } from "./workspace-lark-authorization.ts";

const reviewSchema = z.object({
  enabled: z.boolean(),
  autoJoin: z.boolean(),
  deadline: z.int().nullable(),
  members: z.array(
    z.object({
      accountId: z.string(),
      name: z.string(),
      deadline: z.int().optional(),
      status: z.enum(["verified", "pending", "paused"]),
    }),
  ),
});
const accessSchema = z.object({
  workspaces: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      company: z.string(),
      deadline: z.int(),
      status: z.enum(["pending", "paused"]),
      removed: z.boolean(),
    }),
  ),
});

export function formatDeadline(time: number) {
  return new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function useVerificationReview(id: string, owner: boolean) {
  const transport = useAccountTransport();
  const { service } = useAccountScope();
  const account = useBrowserAccountSession(service).data?.user.id;
  const endpoint = "/v1/workspaces/" + encodeURIComponent(id) + "/lark/verification";
  const query = useQuery({
    queryKey: ["service", transport?.origin, "workspaces", id, "lark-verification", account],
    enabled: owner && !!transport && !!account,
    retry: false,
    refetchInterval: 30000,
    queryFn: async ({ signal }) => {
      if (!transport) return null;
      const response = await transport.fetch(
        new Request(new URL(endpoint, transport.origin), { signal }),
      );
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Retry loading verification");
      return reviewSchema.parse(await response.json());
    },
  });
  const enable = useMutation({
    mutationFn: async (pending: string[]) => {
      if (!transport) throw new Error("Reconnect and try again");
      const response = await transport.fetch(
        new Request(new URL(endpoint, transport.origin), {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pending }),
        }),
      );
      if (!response.ok) throw new Error("Review the current Members and try again.");
    },
    onSettled: () => query.refetch(),
  });
  const automatic = useMutation({
    mutationFn: async (autoJoin: boolean) => {
      if (!transport) throw new Error("Reconnect and try again");
      const response = await transport.fetch(
        new Request(new URL(endpoint, transport.origin), {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ autoJoin }),
        }),
      );
      if (!response.ok) throw new Error("Review the setting and try again.");
      return reviewSchema.parse(await response.json());
    },
    onSettled: () => query.refetch(),
  });
  return { query, enable, automatic };
}

export function VerificationSettings({ id, company }: { id: string; company: string }) {
  const { query, enable, automatic } = useVerificationReview(id, true);
  const [confirm, setConfirm] = useState(false);
  const [review, setReview] = useState<z.infer<typeof reviewSchema> | undefined>();
  if (query.isError)
    return <Button onClick={() => void query.refetch()}>Retry loading verification</Button>;
  if (!query.data) return null;
  const pending = review?.members.filter((m) => m.status === "pending") ?? [];
  return (
    <SettingsGroup>
      <SettingsRow label="Lark verification">
        {query.data.enabled ? (
          <span>Lark verification is on</span>
        ) : (
          <Button
            size="small"
            onClick={() => {
              enable.reset();
              setReview(query.data ?? undefined);
            }}
          >
            Turn on verification...
          </Button>
        )}
      </SettingsRow>
      {query.data.enabled && (
        <SettingsRow
          label="Company members join automatically"
          description={
            query.data.autoJoin
              ? company + " members join as Members after verification."
              : "Without an invitation, " + company + " members send an Access request."
          }
        >
          <Switch
            size="md"
            aria-label="Company members join automatically"
            checked={query.data.autoJoin}
            disabled={automatic.isPending}
            onCheckedChange={(checked) => {
              automatic.reset();
              if (checked) setConfirm(true);
              else automatic.mutate(false);
            }}
          />
        </SettingsRow>
      )}
      {automatic.isError && (
        <p role="alert">Could not change automatic joining. Check your connection and try again.</p>
      )}
      <AlertDialog open={confirm && query.data.enabled} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Let {company} members join automatically?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone verified at {company} can join this Workspace as a Member without an invitation
              or approval.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              onClick={() => {
                setConfirm(false);
                automatic.mutate(true);
              }}
            >
              Allow automatic joining
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={!!review && !query.data.enabled}
        onOpenChange={(open) => {
          if (!open && !enable.isPending) setReview(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn on Lark verification?</AlertDialogTitle>
            <AlertDialogDescription>
              {pending.length
                ? "These Members have 7 days to verify with " +
                  company +
                  " in Lark. After that, their access pauses."
                : "All current Members have verified with " + company + " in Lark."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pending.length > 0 && (
            <ul className="max-h-48 overflow-auto">
              {pending.map((m) => (
                <li key={m.accountId}>{m.name}</li>
              ))}
            </ul>
          )}
          <p className="text-label text-fg-muted">
            The Owner and Guests are exempt. Offline devices keep their local copy until they
            reconnect.
          </p>
          {enable.isError && (
            <p role="alert">
              The review changed or the connection failed. Cancel and review the Members again.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enable.isPending}>Cancel</AlertDialogCancel>
            <Button
              disabled={enable.isPending || enable.isError}
              onClick={() => enable.mutate(pending.map((m) => m.accountId))}
            >
              {enable.isPending ? "Turning on..." : "Turn on verification"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsGroup>
  );
}

export function useVerificationAccess() {
  const { service } = useAccountScope();
  const transport = useAccountTransport();
  const account = useBrowserAccountSession(service).data?.user.id;
  const client = useQueryClient();
  const queryKey = ["service", transport?.origin, "lark-access", account];
  return useQuery({
    queryKey,
    refetchOnWindowFocus: "always",
    enabled: !!transport && !!account,
    refetchInterval: 30000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!transport) return [];
      const response = await transport.fetch(
        new Request(new URL("/v1/lark/access", transport.origin), { signal }),
      );
      if (response.status === 404) return [];
      if (!response.ok) throw new Error("Retry loading Workspace access");
      const next = accessSchema.parse(await response.json()).workspaces;
      const previous = client.getQueryData<typeof next>(queryKey);
      // A different device may have restored access. Keep the notice visible
      // until the list catches up, so a stale list cannot look like removal.
      if (
        previous?.some(
          (item) =>
            item.status === "paused" &&
            !next.some((row) => row.id === item.id && row.status === "paused"),
        )
      ) {
        await client.invalidateQueries({ queryKey: workspacesQueryKeys.scope(transport.origin) });
      }
      return next;
    },
  });
}

export function VerificationNotice({
  access,
}: {
  access: z.infer<typeof accessSchema>["workspaces"][number];
}) {
  const desktop = useDesktopHost();
  const { action, result, choice } = useLarkVerification(access.id);
  const paused = access.status === "paused";
  const deadline = formatDeadline(access.deadline);
  const problem = action.isError
    ? "Check your connection and continue with Lark again."
    : result?.lark === "cancelled"
      ? "You cancelled verification. Continue with Lark to try again."
      : result?.lark === "identity_taken"
        ? "This Lark identity belongs to another Account. Try another Lark account."
        : result?.lark === "mismatch"
          ? "Use your " + access.company + " account in Lark."
          : result?.lark === "failed"
            ? "Lark could not verify you. Try again or ask the Owner to check the app."
            : undefined;
  return (
    <section
      className={
        paused
          ? "flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
          : "mx-3 mb-2 flex flex-wrap items-center gap-3 rounded-card bg-surface-card p-3"
      }
    >
      <div>
        {paused && (
          <h1 className="text-display-sm font-semibold">Your access to {access.name} is paused</h1>
        )}
        <p className="text-body text-fg-muted">
          {paused
            ? (access.removed
                ? "You removed your Lark sign-in method. "
                : "You missed the " + deadline + " deadline. ") +
              "Verify with " +
              access.company +
              " in Lark to get back in."
            : "Verify with " +
              access.company +
              " in Lark by " +
              deadline +
              ". " +
              access.name +
              " will pause your access if you miss the deadline."}
        </p>
        {desktop && action.isSuccess && (
          <p>Finish verification in your browser, then return here.</p>
        )}
        {choice && !action.isError && (
          <p>Link your Lark account to verify with {choice.company}.</p>
        )}
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
      </div>
      <Button disabled={action.isPending} onClick={() => action.mutate()}>
        {action.isPending
          ? "Checking with Lark..."
          : choice && !action.isError
            ? "Link Lark and verify"
            : "Continue with Lark"}
      </Button>
    </section>
  );
}

export function useLarkVerification(workspaceId: string, origin?: URL, token?: string) {
  const scope = useAccountScope();
  const useSystemBrowser = useDesktopHost();
  const service = origin ?? scope.service;
  const path = window.location.pathname + window.location.search;
  const result = service && larkResult(service, path);
  const choice = result?.lark === "choice" ? result : undefined;
  const action = useMutation({
    mutationFn: async () => {
      if (!service) throw new Error("Reconnect");
      if (useSystemBrowser && !token) {
        const url = new URL("/v1/lark/verify", service);
        url.searchParams.set("workspaceId", workspaceId);
        openBeside(url.href);
        return;
      }
      if (choice && !action.isError) {
        const response = await linkVerification(service, choice.pending);
        if ("linked" in response) {
          clearLark(service);
          window.location.reload();
          return;
        }
        throw new Error("Lark belongs to another Account");
      }
      if (token) {
        const bearer = readAccountBearerToken(service);
        if (!bearer) throw new Error("session_required");
        leaveApp(await launchLark(service, { token, verify: true }, path, bearer));
        return;
      }
      leaveApp(await startCompanyLark(service, workspaceId, path));
    },
  });
  return { action, result, choice };
}
