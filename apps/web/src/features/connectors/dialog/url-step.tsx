import { useId } from "react";

import { cn } from "../../../ui/index.ts";
import { Choices } from "./choices.tsx";
import type { ConnectorPlace } from "./sign-in-target.ts";
import { STEP_HELP, STEP_INPUT, STEP_INPUT_WELL, StepField, StepFrame } from "./step-frame.tsx";

/** How to sign in to a server that was added by its address. */
export type ServerSignIn = "discover" | "token" | "none";

export interface ServerDraft {
  readonly address: string;
  readonly signIn: ServerSignIn;
  readonly token: string;
}

export const EMPTY_SERVER: ServerDraft = { address: "", signIn: "discover", token: "" };

export interface ServerTrouble {
  readonly address?: string | undefined;
  readonly token?: string | undefined;
  /** The server does not say how to sign in, so `Paste a token` was chosen for the owner. */
  readonly needsToken?: boolean | undefined;
}

const WAYS = [
  { value: "discover", label: "Find out for me" },
  { value: "token", label: "Paste a token" },
  { value: "none", label: "No sign-in" },
] as const satisfies readonly { value: ServerSignIn; label: string }[];

const HINTS: Readonly<Record<ServerSignIn, string>> = {
  discover: "Sigo asks the server. If it wants you to sign in, its page opens in your browser.",
  token: "For a server that gave you a token.",
  none: "Only for a server that everyone in your network may use.",
};

/** A server by its address, and how to sign in to it. */
export function UrlStep({
  draft,
  trouble,
  place,
  pending,
  reconnect,
  onChange,
  onConnect,
  onCancel,
}: {
  readonly draft: ServerDraft;
  readonly trouble: ServerTrouble;
  readonly place: ConnectorPlace;
  readonly pending: boolean;
  /** Name of the server when somebody signs in to it again. Its address stays. */
  readonly reconnect?: string | undefined;
  readonly onChange: (draft: ServerDraft) => void;
  readonly onConnect: () => void;
  readonly onCancel: () => void;
}) {
  const howId = useId();
  const missing = !draft.address.trim() || (draft.signIn === "token" && !draft.token.trim());
  return (
    <StepFrame
      title={reconnect === undefined ? "Add by URL" : `Reconnect ${reconnect}`}
      lead={
        reconnect === undefined
          ? "For a service with an MCP server, such as one your company runs."
          : "Every Bot that uses it goes on by itself."
      }
      button={{
        label: pending ? "Connecting…" : "Connect",
        tone: "main",
        disabled: missing,
        busy: pending,
        onPress: onConnect,
      }}
      onCancel={onCancel}
    >
      <StepField label="Server address" trouble={trouble.address}>
        {({ id, describedBy, invalid }) => (
          <div className={STEP_INPUT_WELL}>
            <input
              id={id}
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus={reconnect === undefined}
              readOnly={reconnect !== undefined}
              placeholder="https://"
              value={draft.address}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              data-slot="connector-address-input"
              onChange={(event) => onChange({ ...draft, address: event.target.value })}
              className={cn(STEP_INPUT, "font-mono text-body-sm")}
            />
          </div>
        )}
      </StepField>
      <div className="mt-4.5 flex flex-col gap-1.5">
        <span id={howId} className="text-label font-medium text-fg-muted">
          Signing in
        </span>
        <Choices
          even
          labelledBy={howId}
          options={WAYS}
          value={draft.signIn}
          onChange={(signIn) => onChange({ ...draft, signIn })}
        />
        <p role="status" className={STEP_HELP}>
          {trouble.needsToken && draft.signIn === "token"
            ? "The server does not say how to sign in. Paste a token from the people who run it."
            : HINTS[draft.signIn]}
        </p>
      </div>
      {draft.signIn === "token" && (
        <StepField
          label="Token"
          trouble={trouble.token}
          help={`It stays on ${place.computerName} and is sent only to this server.`}
        >
          {({ id, describedBy, invalid }) => (
            <div className={STEP_INPUT_WELL}>
              <input
                id={id}
                type="password"
                autoComplete="off"
                autoFocus={trouble.needsToken === true || reconnect !== undefined}
                placeholder="Paste the token"
                value={draft.token}
                aria-invalid={invalid}
                aria-describedby={describedBy}
                data-slot="connector-server-token-input"
                onChange={(event) => onChange({ ...draft, token: event.target.value })}
                className={cn(STEP_INPUT, "font-mono text-body-sm")}
              />
            </div>
          )}
        </StepField>
      )}
    </StepFrame>
  );
}

/** The plan has no room for another server that is added by URL. */
export function UrlLimitStep({
  planName,
  limit,
  onComparePlans,
  onOpenConnectors,
  onCancel,
}: {
  readonly planName: string;
  readonly limit: number;
  readonly onComparePlans: () => void;
  readonly onOpenConnectors: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <StepFrame
      title={limit === 1 ? "The one place is taken" : `All ${limit} places are taken`}
      lead={`Your ${planName} plan has room for ${limit} ${limit === 1 ? "server" : "servers"} added by URL. Disconnect one you no longer use, or compare plans. Services from the list do not count.`}
      quiet={{ label: "Compare plans", onPress: onComparePlans }}
      button={{ label: "Open Connectors", tone: "main", noKey: true, onPress: onOpenConnectors }}
      onCancel={onCancel}
    />
  );
}
