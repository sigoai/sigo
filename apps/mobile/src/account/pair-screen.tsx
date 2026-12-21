import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { paletteFor } from "../platform/theme/palette.ts";
import { Button, hitSlopFor, Icon, type IconName } from "../ui/index.ts";
import type { ReadyPairing } from "./add-device.ts";
import { PairConfirmation } from "./pair-confirmation.tsx";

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
  committed,
}: {
  /** QR payload already present when opened via a system-camera deep link. */
  initialCode: AddDeviceCode | undefined;
  onClose: () => void;
  onConfirm: (ready: ReadyPairing) => Promise<void>;
  committed: () => ReadyPairing | undefined;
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
        <PairConfirmation
          code={code}
          onConfirm={onConfirm}
          committed={committed}
          onRescan={() => setScanned(undefined)}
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
});
