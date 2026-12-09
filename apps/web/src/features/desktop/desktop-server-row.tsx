import { accountQueryKeys } from "@sigo/accounts/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { Button, cn, FieldError, Input, SettingsRow } from "../../ui/index.ts";
import { commonServiceProblemMessage } from "../account/service-switch.tsx";
import { desktopServiceResultSchema, type DesktopServiceResult } from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

type DesktopServiceFailure = Extract<DesktopServiceResult, { ok: false }>;

/** User-facing inline error copy for Desktop self-hosted server validation failures. */
export function desktopServiceErrorMessage(failure: DesktopServiceFailure): string {
  if (failure.reason === "signed_in") return "Sign out before switching servers.";
  if (failure.reason === "no_official") return "No official server is configured in this build.";
  const common = commonServiceProblemMessage(failure);
  if (common) return common;
  switch (failure.reason) {
    case "invalid_address":
      return "Server address must start with https:// and have no path.";
    case "unreachable":
      return "Could not reach this address. Check the URL and your network.";
    case "unsupported_version":
      return "This server is newer than Sigo Desktop. Update Sigo and try again.";
    case "web_not_allowed":
      return "This server does not allow signing in from here.";
  }
  return "Could not reach this address. Check the URL and your network.";
}

/**
 * Props for the signed-out `Server` row inside the Desktop `Account` card (DeskDevices board, decision 0080).
 */
export interface DesktopServerRowProps {
  /** Hostname of the configured Account Service ("Server"), e.g. `api.sigo.sh`; undefined when no service is configured yet. */
  readonly server: string | undefined;
  /** True when using Sigo's official/default server; false for a custom self-hosted server or unconfigured build. */
  readonly official: boolean;
  /** True while browser sign-in is in progress (hides server switch actions and expanded row per DeskDevices board). */
  readonly signingIn: boolean;
}

/** Signed-out Server row and inline self-hosted server switch inside the Account SettingsGroup (SIGO-405). */
export function DesktopServerRow({ server, official, signingIn }: DesktopServerRowProps) {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  const inputId = useId();
  const [expanded, setExpanded] = useState(false);
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);

  const switchService = useMutation({
    mutationKey: accountQueryKeys.host(),
    retry: false,
    networkMode: "always",
    mutationFn: async (target: string | null): Promise<DesktopServiceResult> => {
      if (!desktop?.setService) return { ok: false, reason: "unreachable" };
      const parsed = desktopServiceResultSchema.safeParse(await desktop.setService(target));
      if (!parsed.success) return { ok: false, reason: "unreachable" };
      return parsed.data;
    },
    onSuccess: (result) => {
      if (result.ok) {
        setError(undefined);
        setAddress("");
        setExpanded(false);
        void queryClient.invalidateQueries({ queryKey: accountQueryKeys.host() });
      } else {
        setError(desktopServiceErrorMessage(result));
      }
    },
    onError: () => {
      setError(desktopServiceErrorMessage({ ok: false, reason: "unreachable" }));
    },
  });

  const showForm = expanded && !signingIn;
  const showRowActions = !signingIn && !showForm;
  const unconfigured = server === undefined;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (switchService.isPending) return;
    setError(undefined);
    switchService.mutate(address);
  }

  function handleCollapseForm() {
    setError(undefined);
    setAddress("");
    setExpanded(false);
  }

  function handleUseOfficial() {
    if (switchService.isPending) return;
    setError(undefined);
    if (official) {
      handleCollapseForm();
      return;
    }
    switchService.mutate(null);
  }

  const description = unconfigured
    ? "Not configured · choose a self-hosted server to sign in"
    : official
      ? "Official · accounts and relay run on Sigo's service"
      : `${server} · self-hosted server`;

  return (
    <>
      <SettingsRow data-slot="desktop-server-row" label="Server" description={description}>
        {showRowActions &&
          (official || unconfigured ? (
            <Button
              type="button"
              variant="ghost"
              size="small"
              className="text-fg-muted"
              onClick={() => {
                setError(undefined);
                setExpanded(true);
              }}
            >
              Use self-hosted server
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="small"
                className="text-fg-muted"
                disabled={switchService.isPending}
                onClick={handleUseOfficial}
              >
                Use the official server
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="small"
                className="text-fg-muted"
                disabled={switchService.isPending}
                onClick={() => {
                  setError(undefined);
                  setExpanded(true);
                }}
              >
                Change server
              </Button>
            </>
          ))}
      </SettingsRow>
      {!showForm && error && (
        <div className="px-panel-p pb-3">
          <FieldError>{error}</FieldError>
        </div>
      )}
      {showForm && (
        <form
          data-slot="desktop-server-form"
          noValidate
          onSubmit={handleSubmit}
          className="m-0 flex max-w-none flex-col gap-2 px-panel-p py-3 not-first:ml-panel-p not-first:border-t not-first:border-line-hair not-first:pl-0"
        >
          <div className="flex items-center gap-3.5">
            <label htmlFor={inputId} className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="text-label text-fg-subtle">Server address</span>
              <Input
                id={inputId}
                type="url"
                name="server"
                size="sm"
                destructive={Boolean(error)}
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value);
                  if (error) setError(undefined);
                }}
                placeholder="https://sigo.example.com"
                aria-label="Server address"
                aria-invalid={error ? true : undefined}
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                disabled={switchService.isPending}
                className={cn(
                  "h-7 rounded-row bg-fill-strong px-2.5 font-mono text-label",
                  !error && "border-transparent",
                )}
              />
            </label>
            {unconfigured ? (
              <Button
                type="button"
                variant="ghost"
                size="small"
                className="text-fg-muted"
                disabled={switchService.isPending}
                onClick={handleCollapseForm}
              >
                Cancel
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="small"
                className="text-fg-muted"
                disabled={switchService.isPending}
                onClick={handleUseOfficial}
              >
                Use the official server
              </Button>
            )}
            <Button type="submit" variant="accent" size="small" loading={switchService.isPending}>
              Continue
            </Button>
          </div>
          {error && <FieldError>{error}</FieldError>}
        </form>
      )}
    </>
  );
}
