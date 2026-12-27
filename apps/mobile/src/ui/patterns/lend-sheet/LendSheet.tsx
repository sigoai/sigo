// The one step between `Lend to a Bot…` and the loan, and the place that says why a terminal cannot be lent
// (board LendDialog, decision 0209). The body of a sheet: its container presents and closes it.
import type { LendingBot } from "@sigo/bots/contract";
import type { LendDialogView, LendStep } from "@sigo/commands/lending";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { BotAvatar } from "../../primitives/bot-avatar/BotAvatar.tsx";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { SheetHeader } from "../sheet-header/SheetHeader.tsx";

export interface LendSheetProps {
  readonly view: LendDialogView<LendingBot>;
  readonly onChoose: (botId: string) => void;
  readonly onLend: () => void;
  /** The next step for a terminal that cannot be lent. */
  readonly onStep: (step: LendStep) => void;
  /** What this app cannot do for the person. The words above the button still say it. */
  readonly withoutSteps?: readonly LendStep[] | undefined;
}

export function LendSheet({ view, onChoose, onLend, onStep, withoutSteps }: LendSheetProps) {
  const colors = useThemeColors();
  const next = view.kind === "cannot" ? view.next : undefined;
  const step = next && !withoutSteps?.includes(next.step) ? next : undefined;
  return (
    <View testID="lend-sheet">
      <SheetHeader title={view.title} titleTestID="lend-title" />
      <View className="gap-4 px-5 pb-2">
        {view.text !== undefined && (
          <Text testID="lend-text" className="text-title text-fg-muted">
            {view.text}
          </Text>
        )}
        {view.kind === "lend" && (
          <>
            {view.bots.length > 1 && (
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel="Bot"
                className="-mx-1 overflow-hidden rounded-card bg-fill-faint"
              >
                {view.bots.map((bot) => {
                  const chosen = bot.botId === view.chosen?.botId;
                  return (
                    <Pressable
                      key={bot.botId}
                      testID={`lend-bot-${bot.botId}`}
                      accessibilityRole="radio"
                      accessibilityLabel={bot.name}
                      accessibilityState={{ checked: chosen }}
                      onPress={() => onChoose(bot.botId)}
                      className={`min-h-[52px] flex-row items-center gap-3.5 px-4 ${chosen ? "bg-fill-selected" : ""}`}
                    >
                      <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" />
                      <Text numberOfLines={1} className="min-w-0 flex-1 text-title text-fg">
                        {bot.name}
                      </Text>
                      {chosen && (
                        <Icon accessible={false} name="checkmark" size={18} color={colors.fg} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            )}
            {view.notes.map((note) => (
              <Text key={note} testID="lend-note" className="text-title font-medium text-fg">
                {note}
              </Text>
            ))}
            {view.problem !== undefined && (
              <Text
                testID="lend-problem"
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                className="text-title text-danger"
              >
                {view.problem}
              </Text>
            )}
            <Button
              full
              variant="primary"
              disabled={view.button.off}
              testID="lend-confirm"
              className="mt-2"
              onPress={onLend}
            >
              {view.button.label}
            </Button>
          </>
        )}
        {step && (
          <Button
            full
            variant={step.step === "takeBack" ? "secondary" : "primary"}
            testID={`lend-step-${step.step}`}
            className="mt-2"
            onPress={() => onStep(step.step)}
          >
            {step.label}
          </Button>
        )}
      </View>
    </View>
  );
}
