import { StyleSheet, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Callout, SettingsGroup, SettingsRow, SkeletonList } from "../ui/index.ts";
import { DeleteAccountGroup } from "./account-deletion.tsx";
import { computerStatus } from "./computer-status.ts";
import { NoComputerGuide } from "./no-computer-guide.tsx";
import { SpacesScrollView } from "./spaces-scroll.tsx";
import { useComputers, type Computer } from "./use-computers.ts";

// Account-route screens: "Account" and "Computers" groups in IOSSettings, and IOSStateNoMachine (NoComputerGuide;
// top-right settings live in settings/settings-screen.tsx; device-code confirmation lives in device-confirm.tsx).
// Welcome and sign-in (IOSStateEmpty) live in welcome-screen.tsx; QR scan enters pair-screen.tsx (IOSPair).

export function ComputersScreen({
  service,
  name,
  email,
  onOpen,
  onConfirmDevice,
  onSignOut,
  onDelete,
  onExpired,
}: {
  service: URL;
  name: string;
  email: string;
  onOpen: (computer: Computer) => void;
  /** Confirm the `sigo computer link --device-code` device code on this phone. */
  onConfirmDevice: () => void;
  onSignOut: () => void;
  onDelete: () => Promise<void>;
  onExpired: () => void;
}) {
  const { computers, readAt: now, failed, retry } = useComputers(service, onExpired);
  return (
    // Settings-style grouped screen (IOSSettings): fill grouped-background so grouped cards separate from the canvas in light mode.
    <SpacesScrollView className="bg-surface-grouped" contentContainerClassName="p-4 gap-6">
      {computers?.environments.length !== 0 && (
        <SettingsGroup caption="Account">
          <SettingsRow label={name} sub={`${email} · ${service.host}`} />
          <SettingsRow
            label="Confirm computer sign-in"
            sub="Enter the device code shown by sigo computer link --device-code"
            chevron
            accessibilityRole="button"
            onPress={onConfirmDevice}
            testID="confirm-device-code"
          />
        </SettingsGroup>
      )}
      {failed && (
        <Callout tone="destructive" action={{ label: "Retry", onPress: retry }}>
          Could not reach the server. The list may be out of date.
        </Callout>
      )}
      {!computers && !failed && (
        <SkeletonList
          count={2}
          accessibilityLabel="Loading My computers"
          itemClassName="h-[52px] w-full rounded-card"
          className="gap-2"
        />
      )}
      {computers && computers.environments.length === 0 && (
        <>
          <NoComputerGuide name={name} onConfirmDevice={onConfirmDevice} />
          <SettingsGroup caption="Account">
            <SettingsRow label={name} sub={`${email} · ${service.host}`} />
          </SettingsGroup>
        </>
      )}
      {computers && computers.environments.length > 0 && (
        <SettingsGroup
          caption="My computers"
          footer="Install Sigo on a computer and sign in with the same account to add it."
        >
          {computers.environments.map((computer) => (
            <SettingsRow
              key={computer.id}
              label={computer.name}
              sub={computerStatus(computer, now)}
              leading={<StatusDot online={computer.online} />}
              chevron={computer.online}
              accessibilityRole="button"
              accessibilityLabel={`${computer.name}, ${computerStatus(computer, now)}`}
              {...(computer.online && { onPress: () => onOpen(computer) })}
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsGroup>
        <SettingsRow label="Sign out" destructive onPress={onSignOut} accessibilityRole="button" />
      </SettingsGroup>
      <DeleteAccountGroup
        name={name}
        computers={computers?.environments.length}
        onDelete={onDelete}
      />
    </SpacesScrollView>
  );
}

function StatusDot({ online }: { online: boolean }) {
  const colors = useThemeColors();
  return (
    <View style={styles.dotBox}>
      <View
        style={[styles.dot, { backgroundColor: online ? colors.statusDone : colors.fgSubtle }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  dotBox: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  dot: { width: 9, height: 9, borderRadius: 999 },
});
