import { type Accessor, computed, Text, View } from "nsh";
import type { WebHostPhase } from "sigo-native";

import { CARD_GAP } from "../shell/narrow-window.ts";
import { Button, CARD_CLASS } from "../ui/index.ts";

type FailureKind = Extract<WebHostPhase, { kind: "failed" }>["reason"]["kind"];

const FAILURES: Readonly<
  Record<FailureKind, { readonly title: string; readonly detail: string; readonly retry: boolean }>
> = {
  unreachable: {
    title: "Can't load this page",
    detail: "Sigo keeps trying in the background and opens the page when it responds.",
    retry: true,
  },
  crashed: {
    title: "This page stopped working",
    detail: "It crashed again after reloading. Your terminals are not affected.",
    retry: true,
  },
  bundleMissing: {
    title: "Sigo is missing files",
    detail: "Reinstall Sigo to open this page. Your terminals still work.",
    retry: false,
  },
  originMissing: {
    title: "This build has no Web app",
    detail: "Start Desktop with pnpm dev:desktop to open this page.",
    retry: false,
  },
};

export interface WebHostStatusProps {
  readonly phase: Accessor<WebHostPhase>;
  readonly title: Accessor<string>;
  /** Set for a full page, whose card is drawn here; a peek is in a native one already. */
  readonly headerInset: Accessor<number | undefined>;
  readonly onRetry: () => void;
}

/** What the main stage shows while the Web surface host has no page (`DeskWebSurfaceHost.dc.html`). */
export function WebHostStatus(props: WebHostStatusProps) {
  const card = () => props.headerInset() !== undefined;
  return (
    <View class="absolute inset-0 z-10 bg-surface-ground">
      <View
        testID="web-host-status"
        class={`flex-1 flex-col bg-surface-pane ${card() ? CARD_CLASS : ""}`}
        style={{ margin: card() ? CARD_GAP : 0 }}
      >
        <View
          class="h-[44px] shrink-0 justify-center px-[18px]"
          style={{ paddingLeft: Math.max(18, (props.headerInset() ?? 0) - CARD_GAP) }}
          desktop={{ windowDrag: card() }}
        >
          <Text class="text-(--text-body) font-medium text-fg">{props.title()}</Text>
        </View>
        <WebHostProgress phase={props.phase} title={props.title} onRetry={props.onRetry} />
      </View>
    </View>
  );
}

/** That the page loads, or why it does not, without a place of its own. */
export function WebHostProgress(props: Omit<WebHostStatusProps, "headerInset">) {
  // Compare by value, so an unrelated snapshot update does not rebuild the view.
  const failure = computed(() => {
    const phase = props.phase();
    return phase.kind === "failed" ? phase.reason.kind : undefined;
  });
  const slow = computed(() => {
    const phase = props.phase();
    return phase.kind === "loading" && phase.slow;
  });

  return () => {
    const kind = failure();
    return kind ? (
      <Failure kind={kind} onRetry={props.onRetry} />
    ) : (
      <Skeleton title={props.title} slow={slow} onRetry={props.onRetry} />
    );
  };
}

function Skeleton(props: {
  readonly title: Accessor<string>;
  readonly slow: Accessor<boolean>;
  readonly onRetry: () => void;
}) {
  const block = "h-[12px] rounded-(--radius-inner) bg-fill-regular";
  return (
    <View
      testID="web-host-skeleton"
      role="status"
      accessibilityLabel={`Loading ${props.title()}`}
      class="w-full max-w-[672px] self-center flex-col gap-3 px-6 py-8"
    >
      <View class={`${block} w-[38%]`} />
      <View class={`${block} w-[92%]`} />
      <View class={`${block} w-[84%]`} />
      <View class={`${block} w-[56%]`} />
      {() =>
        props.slow() ? (
          <View class="flex-row items-center gap-3 pt-3">
            <Text class="text-(--text-body) text-fg-muted">This is taking longer than usual.</Text>
            <Button testID="web-host-reload" label="Reload" onPress={props.onRetry} />
          </View>
        ) : null
      }
    </View>
  );
}

function Failure(props: { readonly kind: FailureKind; readonly onRetry: () => void }) {
  const copy = () => FAILURES[props.kind];
  return (
    <View
      testID="web-host-failure"
      role="alert"
      class="flex-1 flex-col items-center justify-center gap-2 px-6 pb-[44px]"
    >
      <Text class="text-(--text-body-lg) font-semibold text-fg">{copy().title}</Text>
      <Text class="max-w-[420px] text-center text-(--text-body) text-fg-muted">
        {copy().detail}
      </Text>
      {copy().retry ? (
        <Button testID="web-host-retry" class="mt-2" label="Try again" onPress={props.onRetry} />
      ) : null}
    </View>
  );
}
