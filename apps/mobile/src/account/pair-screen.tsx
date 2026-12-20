import { AddDeviceRefused } from "@sigo/access/client";
import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";
import { AccountRequestError } from "@sigo/accounts/client";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { WaitingApproval } from "../environment/join.ts";
import { paletteFor } from "../platform/theme/palette.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, hitSlopFor, Icon, type IconName } from "../ui/index.ts";
import { createPhonePairing, PairingContextChanged, type PairingReview } from "./add-device.ts";

type Pairing = ReturnType<typeof createPhonePairing>;
export type ReadyPairing = Awaited<ReturnType<Pairing["connect"]>>;

const scanAgain = 'Open "Add phone" on your computer and scan a new QR code.';
const refusalMessages: Readonly<Record<string, string>> = {
  login_rejected: `This QR code was used, expired or cancelled. ${scanAgain}`,
  invalid_ticket: `This QR code was used, expired or cancelled. ${scanAgain}`,
  not_in_account: `This computer is missing from the selected account. ${scanAgain}`,
  key_mismatch: `This QR code does not match the computer. ${scanAgain}`,
  device_revoked: 'Open "Account and devices" on the computer to restore access for this phone.',
  approval_denied: `The request was declined. ${scanAgain}`,
  approval_expired: `The request expired. ${scanAgain}`,
  approval_cancelled: `The request was cancelled. ${scanAgain}`,
};

function pairingProblem(error: unknown) {
  if (error instanceof AddDeviceRefused)
    return { message: refusalMessages[error.reason] ?? scanAgain, retry: false };
  if (error instanceof PairingContextChanged)
    return { message: `Your account or service changed. ${scanAgain}`, retry: false };
  if (error instanceof AccountRequestError && [404, 405, 501].includes(error.status))
    return { message: "Update your Sigo service to confirm this QR code.", retry: false };
  if (error instanceof EnvironmentUpdateRequired)
    return { message: "Update Sigo on the computer, then scan a new QR code.", retry: false };
  return { message: "Could not reach the computer or service. Try again.", retry: true };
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
  onRescan,
}: {
  code: AddDeviceCode;
  onConfirm: (ready: ReadyPairing) => Promise<void>;
  onRescan: () => void;
}) {
  const colors = useThemeColors();
  const attempt = useRef<Pairing | undefined>(undefined);
  const busy = useRef(false);
  const [working, setWorking] = useState(true);
  const [review, setReview] = useState<PairingReview>();
  const [waiting, setWaiting] = useState<WaitingApproval>();
  const [problem, setProblem] = useState<ReturnType<typeof pairingProblem>>();
  const insets = useSafeAreaInsets();

  function fail(current: Pairing, error: unknown) {
    if (attempt.current !== current) return;
    const next = pairingProblem(error);
    if (!next.retry) {
      setWaiting(undefined);
      current.dispose();
    }
    setProblem(next);
  }

  function finish(current: Pairing) {
    if (attempt.current !== current) return;
    busy.current = false;
    setWorking(false);
  }

  async function perform(current: Pairing, work: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      fail(current, error);
    } finally {
      finish(current);
    }
  }

  async function reviewAttempt(current: Pairing) {
    const next = await current.review();
    if (attempt.current === current) setReview(next);
  }

  useEffect(() => {
    const current = createPhonePairing(code);
    attempt.current = current;
    busy.current = true;
    void reviewAttempt(current)
      .catch((error: unknown) => fail(current, error))
      .finally(() => finish(current));
    return () => {
      attempt.current = undefined;
      current.dispose();
    };
  }, [code]);

  function confirm() {
    const current = attempt.current;
    if (!current) return;
    if (!review) {
      void perform(current, () => reviewAttempt(current));
      return;
    }
    void perform(current, async () => {
      const ready = await current.connect((next) => {
        if (attempt.current === current) setWaiting(next);
      });
      if (attempt.current !== current) return;
      setWaiting(undefined);
      await onConfirm(ready);
    });
  }

  const service = new URL(code.service);
  return (
    <View
      accessibilityLabel="Confirm phone connection"
      style={[
        styles.sheet,
        { backgroundColor: colors.surfaceModal, paddingBottom: insets.bottom + 8 },
      ]}
      testID="pair-sheet"
    >
      <View style={[styles.grabber, { backgroundColor: colors.fgMuted }]} />
      <ScrollView contentContainerStyle={styles.sheetContent}>
        <Text accessibilityRole="header" className="text-title-lg font-bold text-fg">
          {waiting ? "Approve this phone" : "Connect to computer"}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.fillStrong }]}>
          <Icon name="laptop-outline" size={20} color={colors.fgMuted} />
          <View style={styles.accountText}>
            <Text className="text-body font-semibold text-fg">{code.computer}</Text>
            <Text className="text-body text-fg-muted">
              {review?.target.name || code.account} · {service.host}
            </Text>
          </View>
        </View>
        {review?.action === "Switch account and connect" && review.current && (
          <Text className="text-body text-fg-muted">
            Currently signed in as {review.current.account} · {review.current.service}
          </Text>
        )}
        {waiting && (
          <>
            <Text className="text-body text-fg">
              On {code.computer}, approve {mobileDeviceLabel().name} with this verification code.
            </Text>
            <Text
              accessibilityLabel={`Verification code ${waiting.code}`}
              className="text-title-lg font-bold text-fg"
              selectable
            >
              {waiting.code}
            </Text>
          </>
        )}
        {problem && (
          <Callout tone="destructive" alert testID="pair-refused">
            {problem.message}
          </Callout>
        )}
      </ScrollView>
      {waiting && !problem ? (
        <Button
          full
          size="large"
          variant="secondary"
          onPress={() => {
            attempt.current?.dispose();
            onRescan();
          }}
        >
          Cancel request
        </Button>
      ) : problem && !problem.retry ? (
        <Button
          full
          size="large"
          onPress={() => {
            attempt.current?.dispose();
            onRescan();
          }}
        >
          Scan a new QR code
        </Button>
      ) : (
        <Button full size="large" loading={working} onPress={confirm} testID="pair-confirm">
          {problem ? "Try again" : (review?.action ?? "Checking account")}
        </Button>
      )}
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
  onConfirm: (ready: ReadyPairing) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const [scanned, setScanned] = useState(initialCode);
  const [torch, setTorch] = useState(false);
  const code = scanned;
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
          Scan to connect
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
        <ScannedSheet code={code} onConfirm={onConfirm} onRescan={() => setScanned(undefined)} />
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
    maxHeight: "65%",
    borderTopLeftRadius: 34,
    borderTopRightRadius: 34,
    paddingTop: 8,
    paddingHorizontal: 20,
    gap: 12,
  },
  grabber: { alignSelf: "center", width: 36, height: 5, borderRadius: 999, opacity: 0.4 },
  sheetContent: { paddingVertical: 6, gap: 12 },
  accountText: { flex: 1 },
  card: {
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
});
