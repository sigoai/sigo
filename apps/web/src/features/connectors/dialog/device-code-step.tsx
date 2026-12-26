import { connectorErrorText, type DeviceCode, type DeviceSignIn } from "@sigo/connectors/headless";
import { useState } from "react";

import { cn, Skeleton, useCopied } from "../../../ui/index.ts";
import { copyText } from "../../../ui/lib/clipboard.ts";
import {
  SMALL_BUTTON,
  SMALL_BUTTON_TONE,
  STEP_HELP,
  StepFrame,
  type StepFrameProps,
} from "./step-frame.tsx";

export interface DeviceCodeStepProps {
  /** Name of the service. */
  readonly name: string;
  readonly signIn: DeviceSignIn;
  /** An existing connection is signed in again. */
  readonly again?: boolean | undefined;
  /** Who will use the connection, such as the name of the Bot. */
  readonly who: string;
  readonly computerName: string;
  /** Only for a service that also takes a token. */
  readonly onUseToken?: (() => void) | undefined;
  readonly onCancel: () => void;
}

/**
 * Signing in with a code that the owner enters on the page of the service, on any device
 * (DeskAddConnector: `code`, `codeOpened`, `codeExpired`). Pair it with `useDeviceSignIn`.
 */
export function DeviceCodeStep({
  name,
  signIn,
  again = false,
  who,
  computerName,
  onUseToken,
  onCancel,
}: DeviceCodeStepProps) {
  const { phase, restart } = signIn;
  /** The code whose page was opened. A new code starts over. */
  const [opened, setOpened] = useState<string>();
  const [copied, copy] = useCopied();
  const frame = {
    title: `${again ? "Reconnect" : "Connect"} ${name}`,
    lead: `Enter this code on ${name}, then choose the repositories ${who} may see.`,
    quiet: onUseToken && { label: "Use a token instead", onPress: onUseToken },
    onCancel,
  } satisfies Partial<StepFrameProps>;
  const copyCode = (code: DeviceCode, then?: () => void) =>
    copy(async () => {
      const done = await copyText(
        code.userCode,
        "Could not copy the code. Type it on the page instead.",
      );
      then?.();
      return done;
    });
  const open = (code: DeviceCode) => {
    window.open(code.verificationUrl, "_blank", "noopener,noreferrer");
    setOpened(code.userCode);
  };

  switch (phase.kind) {
    case "starting":
    case "done":
      return (
        <StepFrame
          {...frame}
          button={{
            label: `Copy and open ${name}`,
            tone: "main",
            disabled: true,
            onPress: () => undefined,
          }}
        >
          <CodeWell>
            <Skeleton
              role="status"
              aria-label={phase.kind === "done" ? "Signed in" : "Getting a code"}
              className="h-9 w-44"
            />
          </CodeWell>
        </StepFrame>
      );
    case "ended":
      return (
        <StepFrame
          {...frame}
          title={`${name} is not connected`}
          lead={connectorErrorText(
            phase.error,
            `${computerName} could not be reached. Nothing was changed. Check that it is on, then try again.`,
          )}
          button={{ label: "Try again", tone: "main", onPress: restart }}
        />
      );
    case "expired":
      return (
        <StepFrame
          {...frame}
          lead="The code was not entered in time. Nothing was changed."
          button={{ label: "Get a new code", tone: "main", onPress: restart }}
        >
          <CodeWell>
            <Code name={name} value={phase.code.userCode} old />
          </CodeWell>
        </StepFrame>
      );
    case "code": {
      const { code } = phase;
      const waiting = opened === code.userCode;
      return (
        <StepFrame
          {...frame}
          now={waiting ? `Waiting for ${name}…` : undefined}
          help={
            waiting
              ? `The code works for ${code.minutes} ${code.minutes === 1 ? "minute" : "minutes"}. The sign-in stays on ${computerName}. Sigo’s servers never see it.`
              : undefined
          }
          button={
            waiting
              ? { label: `Open ${name} again`, tone: "soft", onPress: () => open(code) }
              : {
                  label: `Copy and open ${name}`,
                  tone: "main",
                  // The page takes the focus, and the clipboard refuses a page without it.
                  onPress: () => copyCode(code, () => open(code)),
                }
          }
        >
          <CodeWell>
            <Code name={name} value={code.userCode} />
            <button
              type="button"
              onClick={() => copyCode(code)}
              className={cn(SMALL_BUTTON, SMALL_BUTTON_TONE.soft)}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </CodeWell>
          <p className={cn(STEP_HELP, "mt-2")}>
            Enter it at{" "}
            <span className="font-mono text-body-sm text-fg">{address(code.verificationUrl)}</span>,
            on any device.
          </p>
        </StepFrame>
      );
    }
  }
}

function CodeWell({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="mt-4.5 flex min-h-16 items-center gap-3 rounded-card bg-fill-faint py-3.5 pr-3.5 pl-5">
      {children}
    </div>
  );
}

function Code({
  name,
  value,
  old = false,
}: {
  readonly name: string;
  readonly value: string;
  readonly old?: boolean;
}) {
  return (
    <output
      aria-label={old ? `Expired code for ${name}` : `Code for ${name}`}
      data-slot="connector-device-code"
      className={cn(
        "flex-1 font-mono text-display font-medium tracking-wider tabular-nums",
        old && "text-fg-disabled line-through",
      )}
    >
      {value}
    </output>
  );
}

/** The address as somebody types it on another device. */
function address(url: string): string {
  const { host, pathname } = new URL(url);
  return `${host}${pathname === "/" ? "" : pathname}`;
}
