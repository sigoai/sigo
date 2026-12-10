import { readServiceAddress } from "@sigo/relay/contract";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";

import { Button, FieldError, Input, Label } from "../../ui/index.ts";
import { probeService, type ServiceProbe } from "./account-api.ts";
import { leaveApp } from "./page-location.ts";
import { isOfficial, officialService, serviceHome } from "./service-choice.ts";

// "Server · Official / Use self-hosted server" at the bottom of the WebPair board: enter address -> read `/.well-known/sigo` to validate
// -> redirect to that service's sign-in page only if valid; otherwise stay on the current service and explain why.

export type ServiceProblem = Extract<ServiceProbe, { ok: false }>;

/** Shared copy for service metadata validation errors common to both Web and Desktop. */
export function commonServiceProblemMessage(problem: ServiceProblem): string | undefined {
  switch (problem.reason) {
    case "not_sigo":
      return "This address is not a Sigo service.";
    case "origin_mismatch": {
      const declaredHost = URL.parse(problem.declared)?.host ?? problem.declared;
      return `This server declares its address as ${declaredHost}, which doesn't match the URL entered. Check its SIGO_SERVICE_ORIGIN.`;
    }
    case "no_providers":
      return "This server has no sign-in providers configured.";
    default:
      return undefined;
  }
}

/** User-facing reason when a service URL is invalid or misconfigured. */
export function serviceProblemMessage(problem: ServiceProblem, address?: URL): ReactNode {
  const common = commonServiceProblemMessage(problem);
  if (common) return common;
  switch (problem.reason) {
    case "invalid_address":
      return "Service URL must start with https:// and have no path.";
    case "unreachable":
      return "Could not reach this address. Check the URL and network.";
    case "unsupported_version":
      return "This server is newer than this web app. Refresh the page and try again.";
    case "web_not_allowed": {
      if (!problem.web) {
        return "This server does not allow signing in from a web browser.";
      }
      const web = new URL(problem.web);
      return (
        <>
          This server only allows signing in from {web.host}.{" "}
          {address && <a href={serviceHome(address, web.origin)}>Sign in at {web.host}</a>}
        </>
      );
    }
    default:
      return undefined;
  }
}

async function switchTo(input: string): Promise<{ address?: URL; problem?: ServiceProblem }> {
  const address = readServiceAddress(input);
  if (!address) return { problem: { ok: false, reason: "invalid_address" } };
  const probe = await probeService(address);
  if (!probe.ok) return { address, problem: probe };
  leaveApp(serviceHome(address));
  return { address };
}

function ServiceForm({ onCancel }: { onCancel: () => void }) {
  const attempt = useMutation({ mutationFn: switchTo });
  const problem = attempt.data?.problem;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get("service");
    attempt.mutate(typeof input === "string" ? input : "");
  }
  return (
    <form onSubmit={submit} className="flex w-full max-w-90 flex-col gap-2 text-left">
      <Label htmlFor="service-address">Service address</Label>
      <Input
        id="service-address"
        name="service"
        type="text"
        inputMode="url"
        autoComplete="url"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="relay.example.com"
        required
        autoFocus
      />
      {problem && <FieldError>{serviceProblemMessage(problem, attempt.data?.address)}</FieldError>}
      {attempt.isError && (
        <FieldError>{serviceProblemMessage({ ok: false, reason: "unreachable" })}</FieldError>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={attempt.isPending}>
          Connect
        </Button>
      </div>
    </form>
  );
}

/** Sign-in page footer: current server and switch trigger. */
export function ServiceFooter({ service }: { service: URL }) {
  const [editing, setEditing] = useState(false);
  const official = isOfficial(service);
  return (
    <footer className="flex flex-col items-center gap-3 p-5 text-body-sm text-fg-muted">
      <span className="flex flex-wrap items-center justify-center gap-1.5">
        Server · {official ? "Official" : service.host}
        {!editing && (
          <Button type="button" variant="link" size="small" onClick={() => setEditing(true)}>
            {official ? "Use self-hosted server" : "Change server"}
          </Button>
        )}
        {!official && officialService && (
          <a href={serviceHome(officialService)} className="no-underline">
            Switch back to Official
          </a>
        )}
      </span>
      {editing && <ServiceForm onCancel={() => setEditing(false)} />}
    </footer>
  );
}
