import { loanLabel } from "@sigo/commands/lending";
import { type Accessor, computed, Text, View } from "nsh";

import { BotMark, CapsuleButton } from "../ui/index.ts";
import type { LendEntry } from "./lending.ts";

/** Who looks after a Lent terminal, in its title row (board DeskLend). */
export function PaneLoan(props: {
  readonly paneId: string;
  readonly entry: Accessor<LendEntry | null>;
}) {
  const loan = computed(() => props.entry()?.loan ?? null);
  const lent = computed(() => loan() !== null);
  return (
    <>
      {() =>
        lent() ? (
          <View
            testID={`pane-loan-${props.paneId}`}
            role="status"
            accessibilityLiveRegion="polite"
            class="ml-1.5 min-w-0 shrink flex-row items-center gap-1.5"
          >
            <BotMark
              size="sm"
              seed={loan()?.avatar.seed ?? 0}
              tone={props.entry()?.computerOffline ? null : (loan()?.avatar.tone ?? null)}
            />
            <Text class="min-w-0 shrink truncate text-(--text-label) text-fg-muted select-none">
              {() => {
                const shown = loan();
                return shown ? loanLabel(shown) : "";
              }}
            </Text>
          </View>
        ) : null
      }
    </>
  );
}

/** Always in sight on a Lent terminal, also while another pane is focused. */
export function PaneTakeBack(props: {
  readonly paneId: string;
  readonly entry: Accessor<LendEntry | null>;
  readonly onTakeBack: (entry: LendEntry) => void;
}) {
  const lent = computed(() => Boolean(props.entry()?.loan));
  return (
    <>
      {() =>
        lent() ? (
          <CapsuleButton
            testID={`pane-take-back-${props.paneId}`}
            tone="filled"
            label="Take back"
            disabled={props.entry()?.computerOffline ?? false}
            onPress={() => {
              const entry = props.entry();
              if (entry) props.onTakeBack(entry);
            }}
          />
        ) : null
      }
    </>
  );
}
