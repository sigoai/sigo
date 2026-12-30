import type {
  TerminalConnectionIssue,
  TerminalFailureScope,
} from "./environment/connection-scope.ts";
import { TerminalNote } from "./ui/index.ts";

/** Three terminal connection failure causes: stream disconnected, failed to open, or terminal itself no longer exists. Copy must remain distinct. */
export type TerminalConnectionKind = "disconnected" | "failed" | "unavailable";

/** Failure classification details for the banner (aligned with `TerminalConnectionIssue`; `scope` defaults to single pane). */
export type TerminalBannerIssue = Pick<
  TerminalConnectionIssue,
  "kind" | "targetName" | "identityMismatch" | "coreUnreachable"
> & {
  readonly scope?: TerminalFailureScope | undefined;
};

/** Format the last frame arrival time as 24-hour HH:MM; 10:42 in the design board is only an example, and the UI must use the real timestamp. */
export function lastFrameClock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

interface BannerCopy {
  title: string;
  retry: string;
  detail: (lastFrameAt: number | undefined) => string;
}

const COPY: Record<TerminalConnectionKind, BannerCopy> = {
  disconnected: {
    title: "Could not reconnect",
    retry: "Retry",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? "No terminal frame received yet."
        : `Showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  },
  failed: {
    title: "Could not open terminal",
    retry: "Retry",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? "Initial connection failed; no previous frame to show."
        : `Showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  },
  unavailable: {
    title: "Terminal link unavailable",
    retry: "Check again",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? "This terminal may have closed or been removed on the computer."
        : `This terminal is no longer available; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  },
};

function resolveScopedCopy(issue: TerminalBannerIssue): BannerCopy {
  const { kind, scope, targetName, identityMismatch, coreUnreachable } = issue;
  if (kind === "unavailable" || !scope || scope === "pane") {
    return COPY[kind];
  }
  if (scope === "transport") {
    return {
      title: "Could not reconnect",
      retry: "Retry",
      detail: (lastFrameAt) =>
        lastFrameAt === undefined
          ? "Connection to the relay or computer was lost; no terminal frame received yet."
          : `Connection to the relay or computer was lost; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
    };
  }
  if (scope === "local_core") {
    return {
      title: coreUnreachable ? "Local core unreachable" : "Could not reconnect",
      retry: "Retry",
      detail: (lastFrameAt) =>
        lastFrameAt === undefined
          ? "Waiting for the local core; no terminal frame received yet."
          : `Waiting for the local core; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
    };
  }
  const name = targetName ?? "This remote machine";
  if (identityMismatch) {
    return {
      title: "Remote machine identity changed",
      retry: "Retry",
      detail: (lastFrameAt) =>
        lastFrameAt === undefined
          ? `${name}'s remote core identity changed from before. This computer and other remote machines are unaffected.`
          : `${name}'s remote core identity changed from before. This computer and other remote machines are unaffected; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
    };
  }
  return {
    title: "Remote machine disconnected, reconnecting",
    retry: "Retry",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? `${name} is temporarily unreachable. This computer and other remote machines are unaffected.`
        : `${name} is temporarily unreachable. This computer and other remote machines are unaffected; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  };
}

/** Why nothing arrives, when this device knows it without asking the terminal. */
export type TerminalReach = "no-internet" | "computer-offline";

/** "a moment ago", "12 minutes ago", "3 hours ago", "2 days ago". */
export function agoWords(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "a moment ago";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 24 * 60
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / (24 * 60)), "day"];
  return `${String(count)} ${unit}${count === 1 ? "" : "s"} ago`;
}

/**
 * The connection to a terminal is gone (IOSTerminal `reconnecting`, `noConnection`, `offline`; SIGO-263): a note over
 * its last lines, above the keys.
 * - What this device knows by itself comes first: no internet, or a computer that is off.
 * - The rest says which of four things stopped: the transport, the local core, a Remote machine, or this one terminal.
 * - The last frame stays, and the note says how old it is.
 */
export function TerminalConnectionBanner({
  issue,
  lastFrameAt,
  reconnecting = false,
  retryExhausted = false,
  reach,
  computer,
  agent,
  now,
  onRetry,
  onSpaces,
}: {
  /** Four-scope failure classification, target name, identity mismatch, and core reachability info. */
  issue: TerminalBannerIssue;
  lastFrameAt?: number | undefined;
  /** A connection attempt is in progress while the previous frame remains visible. */
  reconnecting?: boolean | undefined;
  /** Terminal unavailability was already re-checked once: do not offer another retry to avoid futile actions. */
  retryExhausted?: boolean | undefined;
  reach?: TerminalReach | undefined;
  /** The name of the computer that the terminal runs on. */
  computer?: string | undefined;
  /** The name of the agent in it; left out for a shell. */
  agent?: string | undefined;
  now: number;
  onRetry: () => void;
  /** The way out of a terminal that cannot be opened any more; left out where the list stays beside it. */
  onSpaces?: (() => void) | undefined;
}) {
  const { kind, identityMismatch = false } = issue;
  const testID = "terminal-connection-banner";
  const seen = lastFrameAt === undefined ? "" : agoWords(lastFrameAt, now);
  const lost = kind === "unavailable" || identityMismatch;
  if (!lost && reach === "no-internet")
    return (
      <TerminalNote
        testID={testID}
        title="No internet connection"
        text={`${seen && `This is from ${seen}. `}${agent ?? "The terminal"} keeps running, and your message stays here.`}
      />
    );
  if (!lost && reach === "computer-offline")
    return (
      <TerminalNote
        testID={testID}
        title={`${computer ?? "The computer"} is offline`}
        text={`Its agents keep running.${seen && ` This is how it looked ${seen}.`}`}
      />
    );
  if (reconnecting && !identityMismatch)
    return (
      <TerminalNote
        busy
        testID={testID}
        title={`Connecting to ${computer ?? "the computer"}…`}
        text={`${seen && `This is how it looked ${seen}. `}Your message stays here.`}
      />
    );
  const copy = resolveScopedCopy(issue);
  const action =
    lost && onSpaces
      ? { label: "Back to Terminals", onPress: onSpaces }
      : identityMismatch || (kind === "unavailable" && retryExhausted)
        ? undefined
        : { label: copy.retry, onPress: onRetry };
  return (
    <TerminalNote
      testID={testID}
      title={copy.title}
      text={copy.detail(lastFrameAt)}
      action={action}
    />
  );
}
