import { Text, View } from "react-native";

import type {
  TerminalConnectionIssue,
  TerminalFailureScope,
} from "./environment/connection-scope.ts";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { Button } from "./ui/primitives/button/Button.tsx";
import { Icon } from "./ui/primitives/icon/Icon.tsx";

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
  icon: "cloud-offline-outline" | "alert-circle-outline" | "warning-outline";
  detail: (lastFrameAt: number | undefined) => string;
}

const COPY: Record<TerminalConnectionKind, BannerCopy> = {
  disconnected: {
    title: "Connection lost, reconnecting",
    retry: "Reconnect",
    icon: "cloud-offline-outline",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? "No terminal frame received yet."
        : `Showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  },
  failed: {
    title: "Could not open terminal",
    retry: "Reconnect",
    icon: "alert-circle-outline",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? "Initial connection failed; no previous frame to show."
        : `Showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  },
  unavailable: {
    title: "Terminal link unavailable",
    retry: "Check again",
    icon: "warning-outline",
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
      title: "Connection lost, reconnecting",
      retry: "Reconnect",
      icon: "cloud-offline-outline",
      detail: (lastFrameAt) =>
        lastFrameAt === undefined
          ? "Connection to the relay or computer was lost; no terminal frame received yet."
          : `Connection to the relay or computer was lost; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
    };
  }
  if (scope === "local_core") {
    return {
      title: coreUnreachable ? "Local core unreachable" : "Local core lost, reconnecting",
      retry: "Reconnect",
      icon: "warning-outline",
      detail: (lastFrameAt) =>
        lastFrameAt === undefined
          ? "Companion is reconnecting to the local core; no terminal frame received yet."
          : `Companion is reconnecting to the local core; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
    };
  }
  const name = targetName ?? "This remote machine";
  if (identityMismatch) {
    return {
      title: "Remote machine identity changed",
      retry: "Reconnect",
      icon: "alert-circle-outline",
      detail: (lastFrameAt) =>
        lastFrameAt === undefined
          ? `${name}'s remote core identity changed from before. This computer and other remote machines are unaffected.`
          : `${name}'s remote core identity changed from before. This computer and other remote machines are unaffected; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
    };
  }
  return {
    title: "Remote machine disconnected, reconnecting",
    retry: "Reconnect",
    icon: "cloud-offline-outline",
    detail: (lastFrameAt) =>
      lastFrameAt === undefined
        ? `${name} is temporarily unreachable. This computer and other remote machines are unaffected.`
        : `${name} is temporarily unreachable. This computer and other remote machines are unaffected; showing the last frame from ${lastFrameClock(lastFrameAt)}`,
  };
}

/**
 * Connection interrupted banner (IOSStateReconnect / SIGO-263):
 * - Distinguishes four scopes: environment transport loss, local core unreachable, machine target offline/identity mismatch, and single-pane stream interruption;
 * - Keeps the last frame during interruption with the real update time; unavailable terminals use distinct copy instead of posing as a normal reconnect;
 * - Waits for a fresh first frame after recovery so the user verifies the latest screen before sending under implicit take-control rules.
 */
export function TerminalConnectionBanner({
  issue,
  lastFrameAt,
  reconnecting = false,
  retryExhausted = false,
  onRetry,
  onSpaces,
}: {
  /** Four-scope failure classification, target name, identity mismatch, and core reachability info. */
  issue: TerminalBannerIssue;
  lastFrameAt?: number | undefined;
  /** Reconnect was tapped and connection is being re-established. Button spins while the old frame remains with its last update time. */
  reconnecting?: boolean | undefined;
  /** Terminal unavailability was already re-checked once: do not offer another retry to avoid futile actions. */
  retryExhausted?: boolean | undefined;
  onRetry: () => void;
  /** Prefer returning to Projects when a terminal is unavailable or machine identity mismatches; omitted on iPad where sidebar stays visible. */
  onSpaces?: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const { kind, identityMismatch = false } = issue;
  const copy = resolveScopedCopy(issue);
  const returnToSpaces = (kind === "unavailable" || identityMismatch) && onSpaces !== undefined;
  const action = returnToSpaces
    ? { label: "Back to Projects", onPress: onSpaces }
    : identityMismatch || (kind === "unavailable" && retryExhausted)
      ? undefined
      : { label: copy.retry, onPress: onRetry };
  return (
    <View
      accessibilityRole="alert"
      testID="terminal-connection-banner"
      className="mx-4 mb-2.5 mt-1.5 flex-row items-center gap-3 rounded-banner bg-status-attention-dim px-banner-pad py-3"
    >
      <Icon name={copy.icon} size={22} color={colors.statusAttention} />
      <View className="flex-1">
        <Text className="text-body font-semibold text-fg">
          {reconnecting && !identityMismatch ? "Reconnecting…" : copy.title}
        </Text>
        <Text testID="terminal-connection-detail" className="text-label text-fg-muted">
          {copy.detail(lastFrameAt)}
        </Text>
      </View>
      {reconnecting && !identityMismatch ? (
        <Button
          testID="terminal-connection-banner-button"
          size="regular"
          variant="secondary"
          loading
          disabled
          accessibilityLabel="Reconnecting"
        >
          Reconnecting
        </Button>
      ) : action === undefined ? null : (
        <Button
          testID="terminal-connection-banner-button"
          size="regular"
          variant="secondary"
          accessibilityLabel={action.label}
          onPress={action.onPress}
        >
          {action.label}
        </Button>
      )}
    </View>
  );
}
