import { type Accessor, type JSX, Text, View } from "nsh";

import { CapsuleButton } from "../../ui/index.ts";
import type { PaneTransferNotice } from "./pane-chrome-model.ts";

/**
 * What a pane has to say, always at its bottom and always the same: one sentence, what it means,
 * then the buttons (`PaneCard`, rule M7).
 */
export function PaneMessage(props: {
  readonly testID: string;
  readonly title: string;
  readonly meta?: string;
  /** 0 to 100. */
  readonly progress?: number;
  readonly detail?: string;
  readonly buttons?: JSX.Element;
}): JSX.Element {
  return (
    <View
      testID={props.testID}
      role="status"
      accessibilityLiveRegion="polite"
      class="mx-2 mb-2 px-4 py-3.5 shrink-0 flex-col gap-0.5 rounded-(--radius-row) corner-squircle bg-fill-faint"
    >
      <View class="flex-row items-baseline gap-2">
        <Text class="flex-1 min-w-0 truncate text-(--text-body) leading-[20px] font-semibold text-fg select-none">
          {props.title}
        </Text>
        {props.meta ? (
          <Text class="shrink-0 text-(--text-label) text-fg-subtle select-none">{props.meta}</Text>
        ) : null}
      </View>
      {props.progress === undefined ? null : (
        <View
          role="progressbar"
          accessible={true}
          accessibilityLabel={`${props.title}, ${props.progress}%`}
          class="h-1 mt-2 mb-0.5 rounded-(--radius-capsule) bg-fill-strong overflow-hidden"
        >
          <View
            class="h-full rounded-(--radius-capsule) bg-fg-muted"
            style={{ width: `${props.progress}%` }}
          />
        </View>
      )}
      {props.detail ? (
        <Text class="text-(--text-body) leading-[20px] text-fg-muted select-none">
          {props.detail}
        </Text>
      ) : null}
      {props.buttons ? (
        <View class="mt-2.5 flex-row flex-wrap gap-1.5">{props.buttons}</View>
      ) : null}
    </View>
  );
}

export interface PaneObservingBarProps {
  readonly paneId: string;
  readonly observing: Accessor<boolean>;
  readonly otherHolder: Accessor<string>;
  readonly onTakeControl: () => void;
}

/** Another device has the keyboard, so the terminal has its size (`DP-075`, `SIGO-1056`). */
export function PaneObservingBar(props: PaneObservingBarProps) {
  return (
    <>
      {() =>
        props.observing() ? (
          <PaneMessage
            testID={`terminal-pane-observing-${props.paneId}`}
            title={`${props.otherHolder().trim() || "Another device"} is typing here`}
            detail="The terminal keeps the size it has there until you continue here."
            buttons={
              <CapsuleButton
                testID={`terminal-pane-take-control-${props.paneId}`}
                tone="primary"
                label="Continue here"
                onPress={props.onTakeControl}
              />
            }
          />
        ) : null
      }
    </>
  );
}

export interface PaneUploadBarProps {
  readonly paneId: string;
  readonly transfer: Accessor<PaneTransferNotice | null>;
}

/** Feedback for a file on its way into this terminal (`PaneCard.dc.html` `transfer`). */
export function PaneUploadBar(props: PaneUploadBarProps) {
  return (
    <>
      {() => {
        const notice = props.transfer();
        if (!notice) return null;
        const { onRetry, onCancel, onDismiss } = notice;
        const buttons = [
          onRetry ? (
            <CapsuleButton
              testID={`pane-upload-retry-${props.paneId}`}
              tone="primary"
              label="Try again"
              onPress={onRetry}
            />
          ) : null,
          onCancel ? (
            <CapsuleButton
              testID={`pane-upload-cancel-${props.paneId}`}
              tone="filled"
              label="Cancel"
              accessibilityLabel="Cancel upload"
              onPress={onCancel}
            />
          ) : null,
          onDismiss ? (
            <CapsuleButton
              testID={`pane-upload-dismiss-${props.paneId}`}
              tone="filled"
              label="Close"
              accessibilityLabel="Close upload message"
              onPress={onDismiss}
            />
          ) : null,
        ].filter((button) => button !== null);
        return (
          <PaneMessage
            testID={`pane-upload-bar-${props.paneId}`}
            title={notice.title}
            {...(notice.meta && { meta: notice.meta })}
            {...(notice.kind === "uploading" &&
              notice.progressPercent !== undefined && {
                progress: Math.max(0, Math.min(100, Math.round(notice.progressPercent))),
              })}
            {...(notice.detail && { detail: notice.detail })}
            {...(buttons.length > 0 && { buttons: <>{buttons}</> })}
          />
        );
      }}
    </>
  );
}

/** Why nothing moves in a pane while its program may still run. */
export interface PaneConnectionIssue {
  readonly title: string;
  readonly detail: string;
}

export interface PaneBottomBarProps {
  readonly paneId: string;
  readonly connectionIssue: Accessor<PaneConnectionIssue | null>;
  readonly exited: Accessor<boolean>;
  readonly exitCode: Accessor<number | null>;
  readonly onRetryOffline: () => void;
  readonly onRerun: () => void;
  readonly onClosePane: () => void;
}

/** Its computer cannot be reached, else its program ended. */
export function PaneBottomBar(props: PaneBottomBarProps) {
  return (
    <>
      {() => {
        const issue = props.connectionIssue();
        if (issue) {
          return (
            <PaneMessage
              testID={`pane-offline-bar-${props.paneId}`}
              title={issue.title}
              detail={issue.detail}
              buttons={
                <CapsuleButton
                  testID={`pane-offline-retry-${props.paneId}`}
                  tone="primary"
                  label="Try again"
                  onPress={props.onRetryOffline}
                />
              }
            />
          );
        }
        if (!props.exited()) return null;
        const code = props.exitCode();
        return (
          <PaneMessage
            testID={`pane-exit-bar-${props.paneId}`}
            title={code ? "Ended with an error" : "Ended"}
            {...(code && { detail: `Exit code ${code}.` })}
            buttons={
              <>
                <CapsuleButton
                  testID={`pane-exit-rerun-${props.paneId}`}
                  tone="primary"
                  label="Run again"
                  onPress={props.onRerun}
                />
                <CapsuleButton
                  testID={`pane-exit-close-${props.paneId}`}
                  tone="filled"
                  label="Close"
                  onPress={props.onClosePane}
                />
              </>
            }
          />
        );
      }}
    </>
  );
}
