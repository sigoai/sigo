import { type Accessor, Text, View } from "nsh";

import { Button, Icon } from "../../ui/index.ts";
import type { PaneTransferNotice } from "./pane-chrome-model.ts";

export interface PaneObservingBarProps {
  readonly paneId: string;
  readonly observing: Accessor<boolean>;
  readonly otherHolder: Accessor<string>;
  readonly fitLocked: Accessor<boolean>;
  readonly onTakeControl: () => void;
}

/**
 * In-pane `Observing` takeover banner (`PaneCard.dc.html`, `DP-075`, `SIGO-1056`).
 */
export function PaneObservingBar(props: PaneObservingBarProps) {
  return (
    <View>
      {() => {
        if (!props.observing()) return null;
        const holder = props.otherHolder().trim();
        const fitSuffix = props.fitLocked() ? " · Fit locked" : "";
        const copy =
          holder.length > 0
            ? `Observing · ${holder} is in control${fitSuffix}`
            : `Observing · Type or click Take control${fitSuffix}`;
        return (
          <View
            testID={`terminal-pane-observing-${props.paneId}`}
            role="status"
            class="flex-row items-center justify-between gap-2 px-3 py-1.5 bg-surface-card border-b border-line-hair"
          >
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Icon name="eye" size="xs" tone="muted" />
              <Text class="text-(--text-body-sm) text-fg-muted truncate select-none">{copy}</Text>
            </View>
            <Button
              testID={`terminal-pane-take-control-${props.paneId}`}
              variant="secondary"
              size="sm"
              label="Take control"
              accessibilityLabel="Take control"
              onPress={props.onTakeControl}
            />
          </View>
        );
      }}
    </View>
  );
}

export interface PaneOtherInputBarProps {
  readonly paneId: string;
  readonly otherHolder: Accessor<string>;
  readonly observing: Accessor<boolean>;
}

/**
 * Non-blocking banner shown when another connected device just typed into this terminal.
 */
export function PaneOtherInputBar(props: PaneOtherInputBarProps) {
  return (
    <View>
      {() => {
        const holder = props.otherHolder().trim();
        if (holder.length === 0 || props.observing()) return null;
        return (
          <View
            testID={`pane-other-input-${props.paneId}`}
            role="status"
            class="flex-row items-center gap-1.5 px-3 py-1 bg-surface-card border-b border-line-hair"
          >
            <Icon name="keyboard" size="xs" tone="muted" />
            <Text class="text-(--text-body-sm) text-fg-muted truncate select-none">
              {`${holder} just typed`}
            </Text>
          </View>
        );
      }}
    </View>
  );
}

export interface PaneUploadBarProps {
  readonly paneId: string;
  readonly transfer: Accessor<PaneTransferNotice | null | undefined>;
}

/**
 * File upload / paste transfer feedback strip (`PaneCard.dc.html` `transfer` slot).
 */
export function PaneUploadBar(props: PaneUploadBarProps) {
  return (
    <View>
      {() => {
        const notice = props.transfer();
        if (!notice) return null;
        const iconName =
          notice.kind === "error"
            ? "alert-circle"
            : notice.kind === "done"
              ? "check-circle-2"
              : "paperclip";
        const iconTone =
          notice.kind === "error" ? "danger" : notice.kind === "done" ? "done" : "muted";
        return (
          <View
            testID={`pane-upload-bar-${props.paneId}`}
            role="status"
            class="flex-row items-center justify-between gap-2 px-3 py-1.5 bg-surface-card border-b border-line-hair"
          >
            <View class="flex-row items-center gap-2 min-w-0 flex-1">
              <Icon name={iconName} size="xs" tone={iconTone} />
              <Text class="text-(--text-body-sm) text-fg truncate select-none">{notice.title}</Text>
              {notice.meta ? (
                <Text class="text-(--text-caption) text-fg-subtle shrink-0 select-none">
                  {notice.meta}
                </Text>
              ) : null}
              {notice.kind === "uploading" && notice.progressPercent !== undefined ? (
                <View
                  role="progressbar"
                  accessible={true}
                  accessibilityLabel={`Upload progress ${Math.round(notice.progressPercent)}%`}
                  class="w-20 h-1.5 rounded-full bg-fill-hover overflow-hidden shrink-0"
                >
                  <View
                    class="h-full bg-accent rounded-full"
                    style={{
                      width: `${Math.max(0, Math.min(100, Math.round(notice.progressPercent)))}%`,
                    }}
                  />
                </View>
              ) : null}
              {notice.detail ? (
                <Text class="text-(--text-caption) text-fg-muted truncate select-none">
                  {notice.detail}
                </Text>
              ) : null}
            </View>
            <View class="flex-row items-center gap-1 shrink-0">
              {notice.onRetry ? (
                <Button
                  testID={`pane-upload-retry-${props.paneId}`}
                  variant="secondary"
                  size="sm"
                  label="Retry"
                  accessibilityLabel="Retry upload"
                  onPress={notice.onRetry}
                />
              ) : null}
              {notice.onCancel ? (
                <Button
                  testID={`pane-upload-cancel-${props.paneId}`}
                  variant="ghost"
                  size="sm"
                  label="Cancel"
                  accessibilityLabel="Cancel upload"
                  onPress={notice.onCancel}
                />
              ) : null}
              {notice.onDismiss ? (
                <Button
                  testID={`pane-upload-dismiss-${props.paneId}`}
                  variant="ghost"
                  size="sm"
                  label="Close"
                  accessibilityLabel="Dismiss upload notice"
                  onPress={notice.onDismiss}
                />
              ) : null}
            </View>
          </View>
        );
      }}
    </View>
  );
}

export interface PaneBottomBarProps {
  readonly paneId: string;
  readonly connectionIssue: Accessor<string>;
  readonly exited: Accessor<boolean>;
  readonly exitCode: Accessor<number | null>;
  readonly agentState: Accessor<string | null | undefined>;
  readonly attentionMessage: Accessor<string | null>;
  readonly needsYouCount: Accessor<number>;
  readonly onRetryOffline: () => void;
  readonly onRerun: () => void;
  readonly onClosePane: () => void;
  readonly onNextNeedsYou: () => void;
}

/**
 * Priority-ordered pane bottom bar (`PaneCard.dc.html`):
 * 1. Offline retry bar (`Retry`)
 * 2. Exited bar (`Rerun` / `Close pane`)
 * 3. `Waiting for reply` bar (remaining count + `Next`)
 */
export function PaneBottomBar(props: PaneBottomBarProps) {
  return (
    <View>
      {() => {
        if (props.connectionIssue()) {
          return (
            <View
              testID={`pane-offline-bar-${props.paneId}`}
              role="status"
              class="flex-row items-center justify-between gap-2 px-3 py-1.5 bg-surface-card border-t border-line-hair"
            >
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <Icon name="alert-triangle" size="xs" tone="muted" />
                <Text class="text-(--text-body-sm) text-fg-muted truncate select-none">
                  {props.connectionIssue()}
                </Text>
              </View>
              <Button
                testID={`pane-offline-retry-${props.paneId}`}
                variant="secondary"
                size="sm"
                label="Retry"
                accessibilityLabel="Retry connection"
                onPress={props.onRetryOffline}
              />
            </View>
          );
        }

        if (props.exited()) {
          const code = props.exitCode();
          const label = code !== null ? `Process exited (${code})` : "Process exited";
          return (
            <View
              testID={`pane-exit-bar-${props.paneId}`}
              role="status"
              class="flex-row items-center justify-between gap-2 px-3 py-1.5 bg-surface-card border-t border-line-hair"
            >
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <Icon name="circle-x" size="xs" tone="danger" />
                <Text class="text-(--text-body-sm) text-fg-muted truncate select-none">
                  {label}
                </Text>
              </View>
              <View class="flex-row items-center gap-1.5 shrink-0">
                <Button
                  testID={`pane-exit-rerun-${props.paneId}`}
                  variant="secondary"
                  size="sm"
                  icon="rotate-ccw"
                  label="Rerun"
                  accessibilityLabel="Rerun terminal"
                  onPress={props.onRerun}
                />
                <Button
                  testID={`pane-exit-close-${props.paneId}`}
                  variant="ghost"
                  size="sm"
                  label="Close pane"
                  accessibilityLabel="Close pane"
                  onPress={props.onClosePane}
                />
              </View>
            </View>
          );
        }

        if (props.agentState() === "Needs you") {
          const msg = props.attentionMessage()?.trim() || "Waiting for reply";
          const total = props.needsYouCount();
          const remaining = total > 1 ? total - 1 : 0;
          return (
            <View
              testID={`pane-waiting-bar-${props.paneId}`}
              role="status"
              class="flex-row items-center justify-between gap-2 px-3 py-1.5 bg-surface-card border-t border-line-hair"
            >
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                <View class="w-1.5 h-1.5 rounded-full bg-status-attention shrink-0" />
                <Text class="text-(--text-body-sm) text-fg truncate select-none">{msg}</Text>
                {remaining > 0 ? (
                  <Text
                    testID={`pane-waiting-remaining-${props.paneId}`}
                    class="text-(--text-caption) text-fg-subtle shrink-0 select-none"
                  >
                    {`+${remaining} more`}
                  </Text>
                ) : null}
              </View>
              <Button
                testID={`pane-waiting-next-${props.paneId}`}
                variant="secondary"
                size="sm"
                label="Next"
                trailingIcon="arrow-right"
                accessibilityLabel="Next pane needing you"
                onPress={props.onNextNeedsYou}
              />
            </View>
          );
        }

        return null;
      }}
    </View>
  );
}
