import { larkChangesSchema, type larkChangeSchema } from "@sigo/workspaces/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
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
} from "../../ui/index.ts";
import type { AccountTransport } from "../account/account-transport.ts";
import { formatDeadline } from "./workspace-lark-verification.tsx";

export type Changes = z.infer<typeof larkChangesSchema>;
type Change = z.infer<typeof larkChangeSchema>;

function endpoint(transport: AccountTransport, id: string) {
  return new URL("/v1/workspaces/" + encodeURIComponent(id) + "/lark/changes", transport.origin);
}

export function useLarkChanges(transport: AccountTransport, id: string, connected: boolean) {
  return useQuery({
    queryKey: ["service", transport.origin, "workspaces", id, "lark-changes"],
    enabled: connected,
    refetchInterval: 30000,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await transport.fetch(new Request(endpoint(transport, id), { signal }));
      if (result.status === 404) return null;
      if (!result.ok) throw new Error("Retry loading Lark settings");
      return larkChangesSchema.parse(await result.json());
    },
  });
}

export function riskMessage(count: number) {
  if (!count) return "Everyone has another way to sign in.";
  return count === 1
    ? "1 person has no other way to sign in."
    : count + " people have no other way to sign in.";
}

export function LarkChanges({
  transport,
  id,
  name,
  review,
  replace,
  refresh,
}: {
  transport: AccountTransport;
  id: string;
  name: string;
  review: Changes;
  replace: () => void;
  refresh: () => void;
}) {
  const [confirm, setConfirm] = useState<Change>();
  const save = useMutation({
    retry: false,
    mutationFn: async (change: Change) => {
      const response = await transport.fetch(
        new Request(endpoint(transport, id), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(change),
        }),
      );
      if (!response.ok) throw new Error("Review the current settings and try again.");
      if (change.action === "disable")
        z.object({ saved: z.literal(true) }).parse(await response.json());
      else z.object({ removeAt: z.int().nullable() }).parse(await response.json());
    },
    onSettled: refresh,
    onSuccess: () => setConfirm(undefined),
  });
  const { connection, atRisk, enabled, removeAt } = review;
  const disabling = confirm?.action === "disable";
  const scheduled = removeAt !== null;
  return (
    <SettingsGroup>
      {enabled && (
        <SettingsRow label="Verification">
          <Button
            size="small"
            onClick={() => {
              save.reset();
              setConfirm({ action: "disable", connection });
            }}
          >
            Turn off verification...
          </Button>
        </SettingsRow>
      )}
      {scheduled ? (
        <SettingsRow
          label={"Lark sign-in ends on " + formatDeadline(removeAt)}
          description={
            atRisk
              ? riskMessage(atRisk) + " Sigo asks them to add another method."
              : riskMessage(atRisk)
          }
        >
          <Button
            size="small"
            disabled={save.isPending}
            onClick={() => save.mutate({ action: "cancel", connection, removeAt })}
          >
            Cancel removal
          </Button>
        </SettingsRow>
      ) : (
        <SettingsRow label="Lark app">
          <div className="flex flex-wrap gap-2">
            <Button size="small" onClick={replace}>
              Replace Lark app...
            </Button>
            <Button
              size="small"
              onClick={() => {
                save.reset();
                setConfirm({ action: "remove", connection, atRisk });
              }}
            >
              Remove Lark app...
            </Button>
          </div>
        </SettingsRow>
      )}
      {save.isSuccess && save.variables.action === "disable" && (
        <p role="status">
          Verification is off. Members can use {name} and still sign in with Lark.
        </p>
      )}
      {!confirm && save.isError && (
        <p role="alert">Could not cancel removal. Refresh settings and try again.</p>
      )}
      <AlertDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setConfirm(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {disabling ? "Turn off verification?" : "Remove Lark app from " + name + "?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {disabling
                ? "Members can use " +
                  name +
                  " without verifying. Paused Members regain access now. Lark sign-in stays available."
                : "In 7 days, Lark sign-in and verification end. Members can keep using " +
                  name +
                  "."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirm?.action === "remove" && (
            <p>
              {riskMessage(confirm.atRisk)}{" "}
              {confirm.atRisk > 0 && "Sigo will ask them to add one before the deadline."}
            </p>
          )}
          {save.isError && (
            <p role="alert">
              The settings changed or the connection failed. Cancel and review the settings again.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={save.isPending}>Cancel</AlertDialogCancel>
            <Button
              disabled={save.isPending || save.isError}
              variant={disabling ? "primary" : "destructive"}
              onClick={() => confirm && save.mutate(confirm)}
            >
              {disabling ? "Turn off verification" : "Remove Lark app"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsGroup>
  );
}
