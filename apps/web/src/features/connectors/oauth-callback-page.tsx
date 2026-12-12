import { completeConnectorOAuth, parseOAuthCallbackFragment } from "@sigo/connectors/client";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button } from "../../ui/index.ts";
import { takeHashFragment } from "../account/page-location.ts";
import { environmentClient } from "../environment/environment-api.ts";
import {
  createWebConnectorTransport,
  savePendingConnectorOAuthResult,
  takePendingConnectorOAuth,
} from "./connectors-api.ts";

type CallbackResolution =
  | {
      readonly kind: "error";
      readonly message: string;
      readonly returnPath: string;
    }
  | {
      readonly kind: "handoff_remote";
      readonly environmentId: string;
      readonly code: string;
      readonly state: string;
      readonly returnPath: string;
    }
  | {
      readonly kind: "complete_local";
      readonly environmentId: string;
      readonly code: string;
      readonly state: string;
      readonly returnPath: string;
    };

function resolveInitialOAuthCallback(localEnvironmentId: string | undefined): CallbackResolution {
  const rawHash = takeHashFragment();
  const fragment = parseOAuthCallbackFragment(rawHash);
  const pending = takePendingConnectorOAuth();
  const returnPath = pending?.returnPath ?? "/";

  if (!fragment) {
    return { kind: "error", message: "Missing OAuth callback parameters.", returnPath };
  }
  if (fragment.error) {
    return {
      kind: "error",
      message: fragment.errorDescription ?? `Authorization failed: ${fragment.error}`,
      returnPath,
    };
  }
  if (!fragment.code || !fragment.state) {
    return { kind: "error", message: "Incomplete OAuth callback parameters.", returnPath };
  }

  const environmentId = pending?.environmentId ?? localEnvironmentId;
  if (!environmentId) {
    return {
      kind: "error",
      message: "Could not determine target computer for this authorization.",
      returnPath,
    };
  }
  if (pending && pending.state !== fragment.state) {
    return {
      kind: "error",
      message: "OAuth state mismatch. Please restart authorization from your Bot.",
      returnPath,
    };
  }

  if (!localEnvironmentId || localEnvironmentId !== environmentId) {
    return {
      kind: "handoff_remote",
      environmentId,
      code: fragment.code,
      state: fragment.state,
      returnPath,
    };
  }

  return {
    kind: "complete_local",
    environmentId,
    code: fragment.code,
    state: fragment.state,
    returnPath,
  };
}

/**
 * Stateless OAuth callback landing view (`/oauth/callback`, ADR-0030).
 * Receives `#code=...&state=...` bounced from `apps/relay`'s zero-persistence `/oauth/callback`,
 * strips the fragment via `page-location.ts`, and completes PKCE token exchange with Host daemon.
 */
export function OAuthCallbackPage({
  localEnvironmentId,
}: {
  readonly localEnvironmentId: string | undefined;
}) {
  const navigate = useNavigate();
  const [resolution] = useState<CallbackResolution>(() =>
    resolveInitialOAuthCallback(localEnvironmentId),
  );
  const [asyncStatus, setAsyncStatus] = useState<{
    readonly status: "completing" | "done" | "error";
    readonly message: string;
  }>(() =>
    resolution.kind === "error"
      ? { status: "error", message: resolution.message }
      : { status: "completing", message: "Completing service authorization…" },
  );

  useEffect(() => {
    if (resolution.kind === "error") return;

    if (resolution.kind === "handoff_remote") {
      savePendingConnectorOAuthResult({
        environmentId: resolution.environmentId,
        state: resolution.state,
        code: resolution.code,
      });
      void navigate({ to: resolution.returnPath, replace: true });
      return;
    }

    const client = environmentClient({ via: "local", environmentId: resolution.environmentId });
    const transport = createWebConnectorTransport(client);
    const controller = new AbortController();

    void completeConnectorOAuth(
      transport,
      { code: resolution.code, state: resolution.state },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setAsyncStatus({
          status: "done",
          message: `Connected ${res.connection.displayName}. Returning to Sigo…`,
        });
        void navigate({ to: resolution.returnPath, replace: true });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setAsyncStatus({
          status: "error",
          message: "Could not complete token exchange with this computer.",
        });
      });

    return () => {
      controller.abort();
    };
  }, [navigate, resolution]);

  return (
    <main
      aria-label="Service authorization"
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface-ground p-6 text-center"
    >
      <h1 className="m-0 text-title font-semibold text-fg">
        {asyncStatus.status === "error" ? "Authorization failed" : "Connected services"}
      </h1>
      <p className="m-0 max-w-120 text-body text-fg-muted">{asyncStatus.message}</p>
      {asyncStatus.status === "error" && (
        <Button
          type="button"
          variant="primary"
          onClick={() => void navigate({ to: resolution.returnPath, replace: true })}
        >
          Return to Sigo
        </Button>
      )}
    </main>
  );
}
