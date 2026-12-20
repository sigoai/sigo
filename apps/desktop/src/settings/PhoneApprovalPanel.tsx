import { Text, View } from "nsh";
import type { PhonePairingSnapshot } from "sigo-native";

export function PhoneApprovalPanel(props: {
  readonly request: Extract<PhonePairingSnapshot, { phase: "pending" }>;
  readonly compact: boolean;
}) {
  return (
    <View
      testID="desk-add-phone-approval"
      class={`w-[212px] min-h-[144px] shrink-0 rounded-(--radius-card) bg-fill-regular flex-col items-center justify-center gap-2.5 px-3 py-3 ${props.compact ? "self-center" : ""}`}
    >
      <Text class="text-(--text-body) font-semibold text-fg select-none">
        {props.request.deviceName}
      </Text>
      <Text class="text-(--text-label) text-fg-muted select-none">Verification code</Text>
      <Text
        testID="desk-add-phone-approval-code"
        class="text-(--text-title) font-semibold text-fg select-none"
      >
        {props.request.code}
      </Text>
    </View>
  );
}
