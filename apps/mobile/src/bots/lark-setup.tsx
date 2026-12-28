// The setup of Lark on the phone (board IOSBotChatApps, decision 0226): four steps in one sheet that never locks. The
// steps and what is typed live in the headless flow, so they are there when the owner comes back from the browser.
import type { LarkSetupButton, LarkSetupStep, LarkSetupView } from "@sigo/chat-apps/headless";
import { Pressable, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import { openLink } from "../platform/open-link.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { BottomActionBar, Button, Icon, SheetFooter, useExpandSheet } from "../ui/index.ts";
import { HomeScroll } from "./bot-home-parts.tsx";
import { copyText, Failure, HINT } from "./chat-apps-parts.tsx";
import { LarkStepContent } from "./lark-step-content.tsx";

export function LarkSetup({
  view,
  busy,
}: {
  readonly view: LarkSetupView;
  readonly busy: boolean;
}) {
  const { terms, failure } = view;
  useExpandSheet();
  const now = view.steps.findIndex(({ mark }) => mark === "now");
  return (
    <>
      {/* Each step begins at its top, wherever the one before was scrolled to. */}
      <HomeScroll key={now}>
        <View className="px-1">
          <Text accessibilityRole="header" className="text-headline font-bold text-fg">
            {view.title}
          </Text>
          {view.leadOnPhone && (
            <Text className="mt-1 text-title text-fg-muted">{view.leadOnPhone}</Text>
          )}
          <View className="mt-5 gap-3.5">
            {view.steps.map((step, index) => (
              <Step key={step.name} step={step} number={index + 1} busy={busy} />
            ))}
          </View>
          {terms && (
            <>
              <Text className={`mt-5 border-t border-line-hair pt-3 ${HINT}`}>{terms}</Text>
              {failure && <Failure>{failure}</Failure>}
              <View className="mt-6">
                <Actions view={view} />
              </View>
            </>
          )}
        </View>
      </HomeScroll>
      {/* `Connect` comes after what the owner accepts. From then on the buttons stay in reach. */}
      {!terms && (
        <SheetFooter>
          <BottomActionBar variant="stack">
            {failure && <Failure>{failure}</Failure>}
            <Actions view={view} />
          </BottomActionBar>
        </SheetFooter>
      )}
    </>
  );
}

function Actions({ view: { progress, filled, plain } }: { readonly view: LarkSetupView }) {
  return (
    <View className="gap-1">
      {progress && (
        <Text accessibilityLiveRegion="polite" className={`mb-1 text-center ${HINT}`}>
          {progress}
        </Text>
      )}
      {filled && (
        <Button
          full
          variant="primary"
          testID="lark-setup-filled"
          disabled={filled.disabled ?? false}
          onPress={() => void follow(filled)}
        >
          {filled.label}
        </Button>
      )}
      <Button
        full
        variant="ghost"
        testID="lark-setup-plain"
        disabled={plain.disabled ?? false}
        onPress={() => void follow(plain)}
      >
        {plain.label}
      </Button>
    </View>
  );
}

/** Copies first: once another app is in front, this one may no longer write to the clipboard. */
async function follow({ press, url, copies }: LarkSetupButton): Promise<void> {
  if (copies !== undefined)
    await copyText(copies, "the code", `Type it in Lark instead: ${copies}`);
  press();
  if (url !== undefined) await openLink(url);
}

const STEP_STATES: Record<LarkSetupStep["mark"], string> = {
  now: ". Current step",
  later: "",
  done: ". Done",
  passed: "",
};

function Step({
  step: { name, note, mark, show, body },
  number,
  busy,
}: {
  readonly step: LarkSetupStep;
  readonly number: number;
  readonly busy: boolean;
}) {
  return (
    <View className="flex-row gap-3">
      <StepMark mark={mark} number={number} />
      <View className="min-w-0 flex-1">
        <View className="min-h-[24px] flex-row flex-wrap items-center gap-x-1.5">
          <Text
            accessibilityRole="header"
            accessibilityLabel={`Step ${number}: ${name}${note ? ` ${note}` : ""}${STEP_STATES[mark]}`}
            className={`text-title ${mark === "now" ? "font-semibold text-fg" : "font-medium text-fg-muted"}`}
          >
            {name}
            {note && <Text className="font-normal"> {note}</Text>}
          </Text>
          {show && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Show ${name}`}
              onPress={show}
              className="-my-[10px] min-h-[44px] justify-center px-1 active:opacity-70"
            >
              <Text className="text-title font-medium text-fg underline">Show</Text>
            </Pressable>
          )}
        </View>
        {body && <LarkStepContent body={body} busy={busy} />}
      </View>
    </View>
  );
}

/** The heading beside it says the same in words. */
function StepMark({
  mark,
  number,
}: {
  readonly mark: LarkSetupStep["mark"];
  readonly number: number;
}) {
  const colors = useThemeColors();
  switch (mark) {
    case "done":
      return (
        <View className="h-[24px] w-[24px] items-center justify-center">
          <Icon accessible={false} name="checkmark" size={16} color={colors.statusDone} />
        </View>
      );
    case "passed":
      return (
        <View accessible={false} className="h-[24px] w-[24px] items-center justify-center">
          <Svg width={20} height={20} viewBox="0 0 20 20" fill="none">
            <Circle
              cx={10}
              cy={10}
              r={8}
              stroke={colors.fgSubtle}
              strokeWidth={1.5}
              strokeDasharray="2.2 2.827"
            />
            <Path
              d="m6.8 10.3 2.2 2.2 4.2-4.7"
              stroke={colors.fgSubtle}
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </View>
      );
    case "now":
    case "later": {
      const now = mark === "now";
      return (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className={`h-[24px] w-[24px] items-center justify-center rounded-full ${now ? "bg-fill-primary" : "bg-fill-regular"}`}
        >
          <Text className={`text-body font-medium ${now ? "text-fg-on-primary" : "text-fg-muted"}`}>
            {number}
          </Text>
        </View>
      );
    }
  }
}
