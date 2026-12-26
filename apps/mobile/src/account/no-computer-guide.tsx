import { DESKTOP_DOWNLOAD_URL } from "@sigo/accounts/contract";
import { Platform, Share, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  Button,
  Icon,
  IconHero,
  SettingsGroup,
  SettingsRow,
  Spinner,
  useCopy,
  type IconName,
} from "../ui/index.ts";

// Reusable zero-computer onboarding view (IOSStateNoMachine, decision 0110).
// Shared by InboxScreen and ComputersScreen whenever a signed-in account has 0 Computers.

const LINK_COMMAND = "sigo computer link --device-code";
const DOWNLOAD_SHARE_MESSAGE = "Download Sigo Desktop";

function phoneName(): "iPhone" | "phone" {
  return Platform.OS === "ios" ? "iPhone" : "phone";
}

async function shareDesktopDownloadLink(fallbackCopy: (value: string) => void): Promise<void> {
  const payload =
    Platform.OS === "ios"
      ? { url: DESKTOP_DOWNLOAD_URL, message: DOWNLOAD_SHARE_MESSAGE }
      : { message: `${DOWNLOAD_SHARE_MESSAGE}: ${DESKTOP_DOWNLOAD_URL}` };
  try {
    await Share.share(payload);
  } catch {
    // Fall back to copying the download URL if the OS share sheet fails or is unavailable.
    fallbackCopy(DESKTOP_DOWNLOAD_URL);
  }
}

/** The ways to add a computer, for the empty page and for the Add computer sheet. */
export function AddComputerSteps({
  onConfirmDevice,
}: {
  /** Confirm the `sigo computer link --device-code` device code on this phone. */
  readonly onConfirmDevice: () => void;
}) {
  const { copy, isCopied, error } = useCopy();
  const copiedLink = isCopied(DESKTOP_DOWNLOAD_URL);
  const copiedCommand = isCopied(LINK_COMMAND);
  return (
    <SettingsGroup footer={`CLI sign-in shows a device code. Confirm it on this ${phoneName()}.`}>
      <SettingsRow
        label="Send the download link to your computer"
        sub="macOS · Windows · Linux desktop"
        leading={<RowIcon name="download-outline" tone="accent" />}
        {...(copiedLink
          ? { value: "Copied link" }
          : error === DESKTOP_DOWNLOAD_URL && { value: "Copy failed" })}
        accessibilityRole="button"
        onPress={() => void shareDesktopDownloadLink(copy)}
        testID="share-download-link"
      />
      <SettingsRow
        label="Server has no GUI"
        sub={<Text className="font-mono text-label text-fg-muted">{LINK_COMMAND}</Text>}
        leading={<RowIcon name="terminal-outline" />}
        control={
          <Button
            size="small"
            variant="ghost"
            leftIcon={copiedCommand ? "checkmark" : "copy-outline"}
            accessibilityLabel="Copy command"
            testID="copy-sigo-login"
            onPress={() => copy(LINK_COMMAND)}
          >
            {copiedCommand ? "Copied" : error === LINK_COMMAND ? "Copy failed" : "Copy"}
          </Button>
        }
      />
      <SettingsRow
        label="Enter device code from computer"
        leading={<RowIcon name="key-outline" />}
        chevron
        accessibilityRole="button"
        onPress={onConfirmDevice}
        testID="confirm-device-code"
      />
    </SettingsGroup>
  );
}

export interface NoComputerGuideProps {
  readonly name: string;
  readonly onConfirmDevice: () => void;
}

export function NoComputerGuide({ name, onConfirmDevice }: NoComputerGuideProps) {
  return (
    <View style={styles.empty} testID="no-computer">
      <IconHero
        icon="laptop-outline"
        tone="accent"
        size="lg"
        title="No computer yet"
        className="px-3"
      >
        Install Sigo on a computer and sign in as {name}.{"\n"}It appears here automatically once
        the computer is online.
      </IconHero>
      <AddComputerSteps onConfirmDevice={onConfirmDevice} />
      <View accessibilityLiveRegion="polite" style={styles.waiting}>
        <Spinner tone="neutral" />
        <Text className="text-body text-fg-muted">Waiting for computer to come online…</Text>
      </View>
    </View>
  );
}

function RowIcon({ name, tone = "neutral" }: { name: IconName; tone?: "accent" | "neutral" }) {
  const colors = useThemeColors();
  return (
    <View
      style={[
        styles.rowIcon,
        { backgroundColor: tone === "accent" ? colors.accent : colors.fillRegular },
      ]}
    >
      <Icon name={name} size={18} color={tone === "accent" ? colors.fgOnAccent : colors.fg} />
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { gap: 28, paddingTop: 24 },
  waiting: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  rowIcon: {
    width: 34,
    height: 34,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
});
