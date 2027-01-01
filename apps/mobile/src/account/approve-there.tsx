// Where this phone is approved (board IOSStateApproval, decision 0267): the computer as it looks right now, the code to
// compare, and what to press there. On the page of a computer that waits and after scanning its code.
import { Text, View } from "react-native";

import { useElevations } from "../platform/theme/elevation.ts";
import { Spinner } from "../ui/index.ts";
import { useAfter } from "../ui/patterns/chat-thread/useAfter.ts";

/** Nobody answered for this long, so the request may be out of sight. */
const NOT_SEEN_MS = 60_000;

/** Words of the drawn computer stay as large as the drawing when the text of the phone is larger. */
function Drawn({ className, children }: { className: string; children: string }) {
  return (
    <Text allowFontScaling={false} numberOfLines={1} className={className}>
      {children}
    </Text>
  );
}

function ApproveMark() {
  return (
    <View className="rounded-full bg-fill-primary px-[12px] py-[5px]">
      <Drawn className="text-[11px] font-semibold leading-[15px] text-fg-on-primary">Approve</Drawn>
    </View>
  );
}

function Bars({ widths }: { widths: readonly number[] }) {
  return widths.map((width) => (
    <View key={width} className="h-[5px] rounded-full bg-fill-strong" style={{ width }} />
  ));
}

/** The request in the middle of the main window, and after a minute in Settings, where it also waits. */
function ComputerPicture({
  device,
  code,
  inSettings,
}: {
  readonly device: string;
  readonly code: string;
  readonly inSettings: boolean;
}) {
  const { floating } = useElevations();
  const asks = `${device} wants to connect`;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={
        inSettings
          ? "Settings of Sigo on the computer, open at Devices, with this phone and Approve"
          : `Sigo on the computer. In the middle: ${asks}, with the code and Approve`
      }
      className="w-full max-w-[298px] self-center"
    >
      <View className="h-[196px] rounded-b-[4px] rounded-t-[16px] bg-fill-strong p-[7px]">
        <View className="flex-1 flex-row gap-[6px] rounded-b-[2px] rounded-t-[10px] bg-surface-grouped p-[8px]">
          <View className="w-[54px] gap-[7px] pt-[3px]">
            <Bars widths={[34, 46, 40, 50, 30, 44]} />
          </View>
          <View className="flex-1 rounded-[7px] bg-surface-card" />
        </View>
        {inSettings ? (
          <View
            className="absolute bottom-[22px] left-[24px] right-[24px] top-[26px] flex-row rounded-[11px] bg-surface-modal"
            style={{ boxShadow: floating }}
          >
            <View className="w-[84px] gap-[9px] border-r border-line-hair px-[8px] py-[14px]">
              <Bars widths={[42, 52]} />
              <View className="rounded-[6px] bg-fill-selected px-[6px] py-[4px]">
                <Drawn className="text-[11px] font-semibold leading-[15px] text-fg">Devices</Drawn>
              </View>
              <Bars widths={[36]} />
            </View>
            <View className="flex-1 items-start gap-[7px] pl-[12px] pr-[10px] pt-[14px]">
              <Drawn className="text-[11px] font-semibold leading-[15px] text-fg">{asks}</Drawn>
              <Drawn className="font-mono text-[11px] leading-[15px] text-fg-muted">{code}</Drawn>
              <ApproveMark />
            </View>
          </View>
        ) : (
          <View
            className="absolute bottom-[22px] left-[34px] right-[34px] top-[26px] items-center justify-center gap-[4px] rounded-[11px] bg-surface-modal px-[8px]"
            style={{ boxShadow: floating }}
          >
            <Drawn className="text-[12px] font-semibold leading-[16px] text-fg">{asks}</Drawn>
            <Drawn className="text-[15px] leading-[22px] text-fg font-mono-medium">{code}</Drawn>
            <View className="pt-[6px]">
              <ApproveMark />
            </View>
          </View>
        )}
      </View>
      <View className="mx-[-22px] h-[9px] rounded-b-[12px] rounded-t-[2px] bg-fill-strong" />
    </View>
  );
}

export function ApproveThere({
  computer,
  device,
  code,
}: {
  readonly computer: string;
  /** This phone, by the name that the computer shows. */
  readonly device: string;
  readonly code: string;
}) {
  // A new code belongs to the same wait.
  const notSeen = useAfter(NOT_SEEN_MS, computer);
  return (
    <View className="gap-[20px]" testID="waiting-approval">
      <View className="px-[22px]">
        <ComputerPicture device={device} code={code} inSettings={notSeen} />
      </View>
      <View className="items-center gap-[12px]">
        <Text
          accessibilityLabel={`Verification code ${code.split("").join(" ")}`}
          adjustsFontSizeToFit
          numberOfLines={1}
          selectable
          testID="verification-code"
          className="text-[38px] leading-[46px] tracking-widest text-fg font-mono-semibold"
        >
          {code}
        </Text>
        <View
          accessibilityRole="text"
          accessibilityLiveRegion="polite"
          className="flex-row items-center gap-[10px]"
        >
          <Spinner tone="neutral" />
          <Text className="text-body text-fg-muted">Waiting for {computer}</Text>
        </View>
      </View>
      <View className="gap-[8px]">
        <Text
          accessibilityRole="header"
          lineBreakStrategyIOS="push-out"
          className="text-center text-display-sm font-bold text-fg"
        >
          {notSeen ? `Nothing on ${computer}?` : `Press Approve on ${computer}`}
        </Text>
        <Text lineBreakStrategyIOS="push-out" className="text-center text-title text-fg-muted">
          {notSeen
            ? "Open Sigo there. It also waits in Settings, under Devices."
            : "It shows the same code."}
        </Text>
        {/* A computer without a window has only this way (SIGO-1271). */}
        {notSeen && (
          <Text className="text-center text-label text-fg-subtle" testID="approve-in-terminal">
            In a terminal there: run sigo device list, then sigo device approve with the name of
            this phone.
          </Text>
        )}
      </View>
    </View>
  );
}
