import { atStart, type BrowserSignInPhase, type SignInProblem } from "@sigo/connectors/headless";

import { keptOn, whoUses, type ConnectorPlace, type SignInTarget } from "./sign-in-target.ts";
import { StepFrame, type StepFrameProps } from "./step-frame.tsx";

/** A `SignInTarget`, or a server that was added by its address and has no mark. */
export interface BrowserTarget extends Pick<SignInTarget, "reconnect" | "inUse"> {
  readonly entry: { readonly name: string; readonly mark: string | undefined };
}

/** Signing in on the page of the service, in the browser: it waits, saves, or says why it ended. */
export function BrowserStep({
  target,
  place,
  phase,
  onReopen,
  onUseToken,
  onCancel,
}: {
  readonly target: BrowserTarget;
  readonly place: ConnectorPlace;
  readonly phase: BrowserSignInPhase;
  readonly onReopen: () => void;
  /** Only for a service that also takes a token. */
  readonly onUseToken?: (() => void) | undefined;
  readonly onCancel: () => void;
}) {
  const { entry } = target;
  const said =
    phase.kind === "ended" && phase.problem.kind === "refused" ? phase.problem.code : undefined;
  return (
    <StepFrame
      onCancel={onCancel}
      {...stepOf(target, place, phase, onReopen)}
      quiet={
        phase.kind === "ended" && phase.problem.kind === "unsupported" && onUseToken
          ? { label: "Use a token instead", onPress: onUseToken }
          : undefined
      }
    >
      {said !== undefined && (
        <div className="mt-4">
          <span className="text-label font-medium text-fg-muted">What {entry.name} said</span>
          <pre className="m-0 mt-1.5 rounded-row bg-surface-terminal px-3 py-2.25 font-mono text-label leading-4.5 wrap-anywhere whitespace-pre-wrap text-fg-terminal ring-1 ring-line-hair">
            {said}
          </pre>
        </div>
      )}
    </StepFrame>
  );
}

function stepOf(
  target: BrowserTarget,
  place: ConnectorPlace,
  phase: BrowserSignInPhase,
  onReopen: () => void,
): Omit<StepFrameProps, "onCancel" | "children" | "quiet"> {
  const { name, mark } = target.entry;
  switch (phase.kind) {
    case "starting":
    case "waiting": {
      const long = phase.kind === "waiting" && phase.long;
      return {
        way: { mark, state: "go" },
        title: titleOf(target),
        lead: `${name} is open in ${place.host ? "your browser" : "a new tab"}. ${nextOf(target, place)}`,
        now: long ? "Nothing has come back yet" : `Waiting for ${name}…`,
        help: helpOf(target, place, long),
        button: {
          label: `Open ${name} again`,
          tone: long ? "main" : "soft",
          onPress: onReopen,
          disabled: phase.kind === "starting",
        },
      };
    }
    case "saving":
      return {
        way: { mark, state: "full" },
        title: titleOf(target),
        lead: `You are signed in. ${
          place.host ? "You can close the page in your browser." : "You can close the other tab."
        }`,
        now: `Saving it on ${place.computerName}…`,
      };
    case "ended":
      return {
        way: { mark, state: "cut" },
        title: `${name} is not connected`,
        lead: endedBecause(phase.problem, name, place),
        button: { label: "Try again", tone: "main", onPress: onReopen },
      };
  }
}

function titleOf({ entry, reconnect, inUse }: BrowserTarget): string {
  if (reconnect) return `Reconnect ${entry.name}`;
  return inUse ? `Connect another ${entry.name} account` : `Connect ${entry.name}`;
}

function nextOf({ reconnect }: BrowserTarget, place: ConnectorPlace): string {
  if (!reconnect)
    return `Sign in there and choose what ${whoUses(place)} may see. Sigo goes on by itself.`;
  // The account of an added server is its address.
  const { externalAccountLabel, kind } = reconnect.connection;
  const as =
    externalAccountLabel && kind === "catalog"
      ? `as ${externalAccountLabel}`
      : "with the same account";
  return `Sign in ${as} again. Every Bot that uses it goes on by itself.`;
}

function helpOf({ entry, inUse }: BrowserTarget, place: ConnectorPlace, long: boolean): string {
  if (long) return "If you closed the page, open it again. If you are done there, wait a moment.";
  if (!inUse) return keptOn(place);
  const first = inUse.account || "the first one";
  return `${atStart(whoUses(place))} uses one ${entry.name} account at a time. The new one takes the place of ${first}, which stays on ${place.computerName}.`;
}

function endedBecause(problem: SignInProblem, name: string, place: ConnectorPlace): string {
  switch (problem.kind) {
    case "cancelled":
      return "The sign-in was cancelled. Nothing was changed.";
    case "refused":
      return `${name} did not finish the sign-in. Nothing was changed. If it happens again, try later.`;
    case "explained":
    case "unsupported":
    case "needsToken":
      return problem.text;
    case "offline":
      if (problem.unsure)
        return `${place.host ? "Sigo on this computer" : atStart(place.computerName)} did not reply, so the sign-in may have been saved. Look at Connectors before you try again.`;
      return place.host
        ? "Sigo on this computer did not answer, so the sign-in was not saved. Nothing was changed."
        : `${atStart(place.computerName)} could not be reached to save the sign-in. Nothing was changed. Wake it, then try again.`;
  }
}
