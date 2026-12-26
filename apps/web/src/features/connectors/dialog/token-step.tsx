import { connectorErrorText } from "@sigo/connectors/headless";
import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useState } from "react";

import { cn } from "../../../ui/index.ts";
import { atStart, whoUses, type ConnectorPlace, type SignInTarget } from "./sign-in-target.ts";
import {
  SMALL_BUTTON,
  SMALL_BUTTON_TONE,
  STEP_INPUT,
  STEP_INPUT_WELL,
  StepField,
  StepFrame,
} from "./step-frame.tsx";

/** Where a service makes a token. */
const TOKEN_PAGES: Readonly<Record<string, string>> = {
  github: "https://github.com/settings/personal-access-tokens/new",
};

/** Signing in with a token that the owner made on the site of the service. */
export function TokenStep({
  target,
  place,
  pending,
  problem,
  onConnect,
  onEdit,
  onUseCode,
  onCancel,
  initialToken = "",
}: {
  readonly target: SignInTarget;
  readonly place: ConnectorPlace;
  readonly pending: boolean;
  /** Why the last token was not saved. */
  readonly problem: string | undefined;
  readonly onConnect: (token: string) => void;
  /** The token changed, so `problem` is about another one. */
  readonly onEdit: () => void;
  /** Only for a service that can also give a code. */
  readonly onUseCode?: (() => void) | undefined;
  readonly onCancel: () => void;
  readonly initialToken?: string | undefined;
}) {
  const [token, setToken] = useState(initialToken);
  const { entry, reconnect } = target;
  const page = TOKEN_PAGES[entry.id];
  const typed = token.trim();
  return (
    <StepFrame
      title={`${reconnect ? "Reconnect" : "Connect"} ${entry.name} with a token`}
      lead={
        onUseCode
          ? `For an organization that does not allow the Sigo app on ${entry.name}.`
          : `Make a token on the site of ${entry.name}, then paste it here.`
      }
      quiet={onUseCode && { label: "Use a code instead", onPress: onUseCode }}
      button={{
        label: pending ? "Connecting…" : "Connect",
        tone: "main",
        disabled: !typed,
        busy: pending,
        onPress: () => onConnect(typed),
      }}
      onCancel={onCancel}
    >
      <StepField
        label="Token"
        trouble={problem}
        help={`It stays on ${place.computerName}. What the token may see, ${whoUses(place)} may see.`}
      >
        {({ id, describedBy, invalid }) => (
          <div className={STEP_INPUT_WELL}>
            <input
              id={id}
              type="password"
              autoComplete="off"
              autoFocus
              placeholder="Paste the token"
              value={token}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              data-slot="connector-token-input"
              onChange={(event) => {
                setToken(event.target.value);
                onEdit();
              }}
              className={cn(STEP_INPUT, "font-mono text-body-sm")}
            />
            {page !== undefined && (
              <a
                href={page}
                target="_blank"
                rel="noreferrer"
                className={cn(SMALL_BUTTON, SMALL_BUTTON_TONE.quiet, "-mr-2")}
              >
                Make one on {entry.name}
              </a>
            )}
          </div>
        )}
      </StepField>
    </StepFrame>
  );
}

/** Why a token was not saved, with the next step. */
export function tokenProblem(error: unknown, name: string, computerName: string): string {
  const offline = `${atStart(computerName)} could not be reached to save the token. Nothing was changed. Wake it, then try again.`;
  if (!isDaemonRpcError(error)) return offline;
  if (error.domainCode === DOMAIN_CODES.AUTH_FAILED)
    return `${name} did not accept this token. Check that it has not expired, or make a new one.`;
  if (error.domainCode === DOMAIN_CODES.UPSTREAM_ERROR)
    return `${name} did not answer ${computerName}. Nothing was changed. Try again.`;
  return connectorErrorText(error, offline);
}
