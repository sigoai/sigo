import { AddDeviceRefused, type AddDeviceRefusal } from "@sigo/access/client";
import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { paletteFor } from "../platform/theme/palette.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, hitSlopFor, Icon, type IconName } from "../ui/index.ts";
import { isOfficial } from "./service-choice.ts";

// IOSPair board "Scan to sign in": upper half is the camera viewfinder (in-app scanning); after scanning the
// computer's "Add phone" QR code, the bottom sheet displays the Account and computer name, and tapping
// "Sign in and connect" completes Account sign-in and device trust in one step.
// Deep links from the system camera (`sigo://add?...`) open this screen directly with the QR payload populated.

const PROVIDER_LABELS = { github: "GitHub", google: "Google", apple: "Apple" } as const;

const refusalMessages: Record<AddDeviceRefusal | "failed", string> = {
  login_rejected:
    'This QR code has already been used or expired. Reopen "Add phone" on your computer and scan again.',
  invalid_ticket:
    'This QR code has already been used or expired. Reopen "Add phone" on your computer and scan again.',
  not_in_account: "This computer is not linked to the signed-in account. Connection stopped.",
  key_mismatch:
    "The computer key returned by the service does not match the QR code. Connection stopped in case someone is impersonating this computer. Sign in with your account instead, or generate a new QR code on the computer.",
  device_revoked:
    "This phone was previously revoked on this computer. Run sigo devices restore on the computer, then scan again.",
  failed: "Could not reach the computer or account service. Please try again.",
};

/** Signs in and connects, reducing the outcome to a displayable failure reason (avoiding try/catch in the component body). */
async function connect(
  code: AddDeviceCode,
  onConfirm: (code: AddDeviceCode) => Promise<void>,
): Promise<AddDeviceRefusal | "failed" | undefined> {
  try {
    await onConfirm(code);
    return undefined;
  } catch (error) {
    return error instanceof AddDeviceRefused ? error.reason : "failed";
  }
}

function Viewfinder() {
  return (
    <View style={styles.frame} pointerEvents="none">
      <View style={[styles.corner, styles.topLeft]} />
      <View style={[styles.corner, styles.topRight]} />
      <View style={[styles.corner, styles.bottomLeft]} />
      <View style={[styles.corner, styles.bottomRight]} />
    </View>
  );
}

function ScannedSheet({
  code,
  onConfirm,
}: {
  code: AddDeviceCode;
  onConfirm: (code: AddDeviceCode) => Promise<void>;
}) {
  const colors = useThemeColors();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AddDeviceRefusal | "failed">();
  const provider = code.provider ? `${PROVIDER_LABELS[code.provider]} account` : "Account";
  const service = new URL(code.service);
  const from = isOfficial(service) ? code.computer : `${code.computer} · ${service.host}`;

  function confirm() {
    setBusy(true);
    setProblem(undefined);
    void connect(code, onConfirm).then((result) => {
      setBusy(false);
      setProblem(result);
    });
  }

  return (
    <View
      accessibilityLabel="Account found by scan"
      style={[styles.sheet, { backgroundColor: colors.surfaceModal }]}
      testID="pair-sheet"
    >
      <View style={[styles.grabber, { backgroundColor: colors.fgMuted }]} />
      <View style={styles.account}>
        <View style={[styles.avatar, { backgroundColor: colors.accentDim }]}>
          <Text className="text-title-lg font-bold text-accent">
            {code.account.slice(0, 1).toUpperCase()}
          </Text>
        </View>
        <View style={styles.accountText}>
          <Text className="text-title-lg font-bold text-fg">{code.account}</Text>
          <Text className="text-body text-fg-muted">
            {provider} · from {from}
          </Text>
        </View>
      </View>
      <View style={[styles.card, { backgroundColor: colors.fillStrong }]}>
        <Icon name="laptop-outline" size={20} color={colors.fgMuted} />
        <Text className="flex-1 text-body text-fg">
          {code.computers
            ? code.computers === 1
              ? "After signing in you'll see the 1 computer on this account"
              : `After signing in you'll see the ${code.computers} computers on this account`
            : "After signing in you'll see the computers on this account"}
        </Text>
      </View>
      {problem && (
        <Callout tone="destructive" alert testID="pair-refused">
          {refusalMessages[problem]}
        </Callout>
      )}
      <View style={styles.spacer} />
      <Button full size="large" loading={busy} onPress={confirm} testID="pair-confirm">
        Sign in and connect
      </Button>
      <Text className="text-center text-label text-fg-muted">
        The QR code works once. If it is not your computer, close this.
      </Text>
    </View>
  );
}

/** Camera: requests permission and scans QR codes, accepting only "Add phone" links. */
function Camera({
  torch,
  onScanned,
}: {
  torch: boolean;
  onScanned: (code: AddDeviceCode) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  if (!permission) return null;
  if (!permission.granted)
    return (
      <View style={styles.permission}>
        <Text style={styles.onViewfinder} className="text-body">
          Camera access is required to scan QR codes.
        </Text>
        <Button variant="secondary" onPress={() => void requestPermission()}>
          Allow camera access
        </Button>
      </View>
    );
  return (
    <CameraView
      style={StyleSheet.absoluteFill}
      facing="back"
      enableTorch={torch}
      barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onBarcodeScanned={({ data }) => {
        const code = readAddDeviceLink(data);
        if (code) onScanned(code);
      }}
    />
  );
}

/** Circular button on the viewfinder: the viewfinder is always dark, so icons use the dark foreground palette regardless of app theme. */
function ViewfinderButton({
  name,
  label,
  onPress,
}: {
  name: IconName;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={hitSlopFor(BUTTON)}
      style={[styles.button, { backgroundColor: viewfinder.fillStrong }]}
    >
      <Icon name={name} size={18} color={viewfinder.fg} />
    </Pressable>
  );
}

export function PairScreen({
  initialCode,
  onClose,
  onConfirm,
}: {
  /** QR payload already present when opened via a system-camera deep link. */
  initialCode: AddDeviceCode | undefined;
  onClose: () => void;
  /** Signs in and connects; caller leaves this screen on success. Throws AddDeviceRefused if refused. */
  onConfirm: (code: AddDeviceCode) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const [scanned, setScanned] = useState<AddDeviceCode>();
  const [torch, setTorch] = useState(false);
  const code = scanned ?? initialCode;
  return (
    <View style={styles.root} testID="pair-screen">
      <View style={styles.camera}>
        {/* Stop the camera once a QR code is present to avoid duplicate scans. */}
        {!code && <Camera torch={torch} onScanned={setScanned} />}
        <Viewfinder />
        <Text style={styles.hint} className="text-center text-body">
          Open &quot;Add phone&quot; in Sigo on your computer
        </Text>
      </View>
      <View style={[styles.bar, { top: insets.top + 8 }]}>
        <ViewfinderButton name="close" label="Close" onPress={onClose} />
        <Text
          accessibilityRole="header"
          style={styles.onViewfinder}
          className="text-title font-semibold"
        >
          Scan to sign in
        </Text>
        {code ? (
          <View style={styles.button} />
        ) : (
          <ViewfinderButton
            name={torch ? "flashlight" : "flashlight-outline"}
            label={torch ? "Turn off flashlight" : "Turn on flashlight"}
            onPress={() => setTorch((value) => !value)}
          />
        )}
      </View>
      {code && (
        <ScannedSheet
          key={`${code.environmentId}:${code.ticket}`}
          code={code}
          onConfirm={onConfirm}
        />
      )}
    </View>
  );
}

const CORNER = 44;
const BUTTON = 44;
/** Camera viewfinder always uses the dark palette (matching the system camera) regardless of app theme; both platforms use iOS dark (pure black background, IOSPair board). */
const viewfinder = paletteFor("dark", "ios");
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: viewfinder.surfaceCanvas },
  camera: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    height: "62%",
    alignItems: "center",
    justifyContent: "center",
  },
  frame: { width: 220, height: 220 },
  corner: {
    position: "absolute",
    width: CORNER,
    height: CORNER,
    borderColor: viewfinder.fg,
  },
  topLeft: { left: 0, top: 0, borderLeftWidth: 4, borderTopWidth: 4, borderTopLeftRadius: 18 },
  topRight: { right: 0, top: 0, borderRightWidth: 4, borderTopWidth: 4, borderTopRightRadius: 18 },
  bottomLeft: {
    left: 0,
    bottom: 0,
    borderLeftWidth: 4,
    borderBottomWidth: 4,
    borderBottomLeftRadius: 18,
  },
  bottomRight: {
    right: 0,
    bottom: 0,
    borderRightWidth: 4,
    borderBottomWidth: 4,
    borderBottomRightRadius: 18,
  },
  hint: {
    position: "absolute",
    bottom: 24,
    left: 24,
    right: 24,
    color: viewfinder.fgMuted,
  },
  bar: {
    position: "absolute",
    left: 16,
    right: 16,
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  button: {
    width: BUTTON,
    height: BUTTON,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  onViewfinder: { color: viewfinder.fg },
  permission: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    top: "59%",
    borderTopLeftRadius: 34,
    borderTopRightRadius: 34,
    paddingTop: 8,
    paddingHorizontal: 20,
    paddingBottom: 34,
    gap: 12,
  },
  grabber: { alignSelf: "center", width: 36, height: 5, borderRadius: 999, opacity: 0.4 },
  account: { flexDirection: "row", alignItems: "center", gap: 14, paddingTop: 6 },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  accountText: { flex: 1 },
  card: {
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  spacer: { flex: 1 },
});
