import { type Accessor, type JSX, Text, View } from "nsh";

import { CapsuleButton, Icon, type IconName, type IconTone } from "../../ui/index.ts";
import type { PaneTransferNotice } from "./pane-chrome-model.ts";

/** A message that belongs to a pane: a quiet block inside it, words then buttons (decision 0168). */
function PaneMessage(props: {
  readonly testID: string;
  readonly icon: IconName;
  readonly iconTone?: IconTone;
  readonly children: JSX.Element;
  readonly buttons?: JSX.Element;
}): JSX.Element {
  return (
    <View
      testID={props.testID}
      role="status"
      class="m-1.5 min-h-[40px] shrink-0 flex-row items-center gap-2 pl-3 pr-[7px] py-[7px] rounded-(--radius-row) corner-squircle bg-fill-regular"
    >
      <Icon name={props.icon} size="sm" tone={props.iconTone ?? "muted"} />
      <View class="flex-1 min-w-0 flex-row items-center gap-2">{props.children}</View>
      {props.buttons}
    </View>
  );
}

function Words(props: { readonly children: string }): JSX.Element {
  return (
    <Text class="min-w-0 shrink truncate text-(--text-body) text-fg select-none">
      {props.children}
    </Text>
  );
}

export interface PaneObservingBarProps {
  readonly paneId: string;
  readonly observing: Accessor<boolean>;
  readonly otherHolder: Accessor<string>;
  readonly fitLocked: Accessor<boolean>;
  readonly onTakeControl: () => void;
}

/** This window watches while another device has the keyboard (`DP-075`, `SIGO-1056`). */
export function PaneObservingBar(props: PaneObservingBarProps) {
  return (
    <>
      {() => {
        if (!props.observing()) return null;
        const holder = props.otherHolder().trim();
        const fitSuffix = props.fitLocked() ? " · Fit locked" : "";
        return (
          <PaneMessage
            testID={`terminal-pane-observing-${props.paneId}`}
            icon="eye"
            buttons={
              <CapsuleButton
                testID={`terminal-pane-take-control-${props.paneId}`}
                label="Take control"
                onPress={props.onTakeControl}
              />
            }
          >
            <Words>
              {holder.length > 0
                ? `Observing · ${holder} is in control${fitSuffix}`
                : `Observing · Type or click Take control${fitSuffix}`}
            </Words>
          </PaneMessage>
        );
      }}
    </>
  );
}

export interface PaneUploadBarProps {
  readonly paneId: string;
  readonly transfer: Accessor<PaneTransferNotice | null>;
}

const TRANSFER_ICON = {
  uploading: { icon: "file", tone: "muted" },
  done: { icon: "check-circle-2", tone: "done" },
  error: { icon: "alert-circle", tone: "danger" },
} as const;

/** Feedback for a file on its way into this terminal (`PaneCard.dc.html` `transfer`). */
export function PaneUploadBar(props: PaneUploadBarProps) {
  return (
    <>
      {() => {
        const notice = props.transfer();
        if (!notice) return null;
        const { icon, tone } = TRANSFER_ICON[notice.kind];
        const percent =
          notice.kind === "uploading" && notice.progressPercent !== undefined
            ? Math.max(0, Math.min(100, Math.round(notice.progressPercent)))
            : null;
        return (
          <PaneMessage
            testID={`pane-upload-bar-${props.paneId}`}
            icon={icon}
            iconTone={tone}
            buttons={
              <View class="shrink-0 flex-row items-center gap-1">
                {notice.onRetry ? (
                  <CapsuleButton
                    testID={`pane-upload-retry-${props.paneId}`}
                    label="Retry"
                    accessibilityLabel="Retry upload"
                    onPress={notice.onRetry}
                  />
                ) : null}
                {notice.onCancel ? (
                  <CapsuleButton
                    testID={`pane-upload-cancel-${props.paneId}`}
                    tone="quiet"
                    label="Cancel"
                    accessibilityLabel="Cancel upload"
                    onPress={notice.onCancel}
                  />
                ) : null}
                {notice.onDismiss ? (
                  <CapsuleButton
                    testID={`pane-upload-dismiss-${props.paneId}`}
                    tone="quiet"
                    label="Close"
                    accessibilityLabel="Dismiss upload notice"
                    onPress={notice.onDismiss}
                  />
                ) : null}
              </View>
            }
          >
            <View class="flex-1 min-w-0 flex-col gap-1">
              <View class="flex-row items-baseline gap-2">
                <Text class="min-w-0 shrink truncate text-(--text-body) font-medium text-fg select-none">
                  {notice.title}
                </Text>
                {notice.meta ? (
                  <Text class="shrink-0 text-(--text-label) text-fg-subtle select-none">
                    {notice.meta}
                  </Text>
                ) : null}
              </View>
              {percent === null ? null : (
                <View
                  role="progressbar"
                  accessible={true}
                  accessibilityLabel={`Upload progress ${percent}%`}
                  class="h-[3px] rounded-(--radius-capsule) bg-fill-strong overflow-hidden"
                >
                  <View
                    class="h-full rounded-(--radius-capsule) bg-fg-muted"
                    style={{ width: `${percent}%` }}
                  />
                </View>
              )}
              {notice.detail ? (
                <Text class="text-(--text-label) text-fg-muted select-none">{notice.detail}</Text>
              ) : null}
            </View>
          </PaneMessage>
        );
      }}
    </>
  );
}

export interface PaneBottomBarProps {
  readonly paneId: string;
  readonly connectionIssue: Accessor<string>;
  readonly exited: Accessor<boolean>;
  readonly exitCode: Accessor<number | null>;
  readonly onRetryOffline: () => void;
  readonly onRerun: () => void;
  readonly onClosePane: () => void;
}

/** Why nothing moves in this pane: its computer cannot be reached, else its program ended. */
export function PaneBottomBar(props: PaneBottomBarProps) {
  return (
    <>
      {() => {
        if (props.connectionIssue()) {
          return (
            <PaneMessage
              testID={`pane-offline-bar-${props.paneId}`}
              icon="alert-triangle"
              buttons={
                <CapsuleButton
                  testID={`pane-offline-retry-${props.paneId}`}
                  label="Retry"
                  accessibilityLabel="Retry connection"
                  onPress={props.onRetryOffline}
                />
              }
            >
              <Words>{props.connectionIssue()}</Words>
            </PaneMessage>
          );
        }
        if (!props.exited()) return null;
        const code = props.exitCode();
        return (
          <PaneMessage
            testID={`pane-exit-bar-${props.paneId}`}
            icon="circle-x"
            buttons={
              <View class="shrink-0 flex-row items-center gap-1">
                <CapsuleButton
                  testID={`pane-exit-rerun-${props.paneId}`}
                  label="Rerun"
                  accessibilityLabel="Rerun terminal"
                  onPress={props.onRerun}
                />
                <CapsuleButton
                  testID={`pane-exit-close-${props.paneId}`}
                  tone="quiet"
                  label="Close pane"
                  onPress={props.onClosePane}
                />
              </View>
            }
          >
            <Words>{code === null ? "Process exited" : `Process exited (${code})`}</Words>
          </PaneMessage>
        );
      }}
    </>
  );
}
