import { accountQueryKeys } from "@sigo/accounts/headless";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { Button, FieldError, Input, SettingsRow } from "../../ui/index.ts";
import { commonServiceProblemMessage } from "../account/service-switch.tsx";
import { SETTINGS_FIELD_LABEL_CLASS } from "../settings/settings-field.tsx";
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
  /** Whether the server address form is open; the card owns it so Sign in can step back to secondary meanwhile. */
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}

/** Signed-out Server row and inline self-hosted server switch inside the Account SettingsGroup (SIGO-405). */
export function DesktopServerRow({
  server,
  official,
  signingIn,
  expanded,
  onExpandedChange: setExpanded,
}: DesktopServerRowProps) {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  const inputId = useId();
  const helperId = `${inputId}-helper`;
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
        <div className="px-3 pb-3">
          <FieldError>{error}</FieldError>
        </div>
      )}
      {showForm && (
        // Expands inside the card, never a second dialog (decision 0039); the field follows the form rule (decision 0142).
        <form
          data-slot="desktop-server-form"
          noValidate
          onSubmit={handleSubmit}
          className="m-0 flex max-w-none flex-col gap-3 px-3 py-3 not-first:mx-3 not-first:border-t not-first:border-line-hair not-first:px-0"
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className={SETTINGS_FIELD_LABEL_CLASS}>
              Server address
            </label>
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
              aria-describedby={helperId}
              aria-invalid={error ? true : undefined}
              autoComplete="url"
              autoCapitalize="none"
              spellCheck={false}
              disabled={switchService.isPending}
              className="h-7.5 px-3 font-mono text-label"
            />
            {error ? (
              <FieldError id={helperId}>{error}</FieldError>
            ) : (
              <span id={helperId} className="text-label text-fg-subtle">
                Starts with https:// and has no path.
              </span>
            )}
          </div>
          <div className="flex justify-end gap-2">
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
        </form>
      )}
    </>
  );
}
