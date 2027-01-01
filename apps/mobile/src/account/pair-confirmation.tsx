import { AddDeviceRefused, type AddDeviceRefusal } from "@sigo/access/client";
import type { AddDeviceCode } from "@sigo/access/contract";
import { AccountRequestError } from "@sigo/accounts/client";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { WaitingApproval } from "../environment/join.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon } from "../ui/index.ts";
import {
  createPhonePairing,
  PairingComputerChanged,
  PairingContextChanged,
  PairingSessionSaveFailed,
  type PairingReview,
  type ReadyPairing,
} from "./add-device.ts";
import { ApproveThere } from "./approve-there.tsx";

type Pairing = ReturnType<typeof createPhonePairing>;

const scanAgain = "Open Add phone on your computer and scan its new code.";
const refusalMessages: Readonly<Record<AddDeviceRefusal, string>> = {
  login_rejected: `This QR code was used, expired or cancelled. ${scanAgain}`,
  invalid_ticket: `This QR code was used, expired or cancelled. ${scanAgain}`,
  not_in_account: `This computer is missing from the selected account. ${scanAgain}`,
  key_mismatch: `This QR code does not match the computer. ${scanAgain}`,
  device_revoked:
    "This phone was disconnected on the computer. To let it in again, run sigo device list there, then sigo device restore <device>.",
  code_mismatch: `This phone and the computer have different verification codes, so the phone was not added. ${scanAgain}`,
  approval_denied: `The request was declined. ${scanAgain}`,
  approval_expired: `The request expired. ${scanAgain}`,
  approval_cancelled: `The request was cancelled. ${scanAgain}`,
};

function pairingProblem(error: unknown) {
  if (error instanceof AddDeviceRefused)
    return { message: refusalMessages[error.reason], retry: false };
  if (error instanceof PairingContextChanged)
    return { message: `Your account or service changed. ${scanAgain}`, retry: false };
  if (error instanceof PairingSessionSaveFailed)
    return { message: "Could not save the Account session on this phone. Try again.", retry: true };
  if (error instanceof AccountRequestError && [404, 405, 501].includes(error.status))
    return { message: "Update your Sigo service to confirm this QR code.", retry: false };
  if (error instanceof EnvironmentUpdateRequired)
    return { message: "Update Sigo on the computer, then scan a new QR code.", retry: false };
  return { message: "Could not reach the computer or service. Try again.", retry: true };
}

export function PairConfirmation({
  code,
  onConfirm,
  committed,
  onRescan,
}: {
  code: AddDeviceCode;
  onConfirm: (ready: ReadyPairing) => Promise<void>;
  committed: () => ReadyPairing | undefined;
  onRescan: () => void;
}) {
  const colors = useThemeColors();
  const attempt = useRef<Pairing | undefined>(undefined);
  const busy = useRef(false);
  const cancelling = useRef(false);
  const [working, setWorking] = useState(true);
  const [review, setReview] = useState<PairingReview>();
  const [waiting, setWaiting] = useState<WaitingApproval & { readonly computer: string }>();
  const [problem, setProblem] = useState<
    ReturnType<typeof pairingProblem> & { confirmName?: boolean }
  >();
  const insets = useSafeAreaInsets();

  function fail(current: Pairing, error: unknown, replacementCommitted = false) {
    if (attempt.current !== current || cancelling.current) return;
    const next = pairingProblem(error);
    if (next.retry && replacementCommitted)
      next.message = "Your Account changed. Could not finish preparing this phone. Try again.";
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
      if (error instanceof PairingComputerChanged && attempt.current === current) {
        setReview(
          (previous) =>
            previous && { ...previous, computer: error.computer, computerVerified: true },
        );
        setProblem({
          message: "Confirm the verified Computer name to continue.",
          retry: true,
          confirmName: true,
        });
      } else fail(current, error, !!committed());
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
      const ready =
        committed() ??
        (await current.connect((next) => {
          if (attempt.current === current) setWaiting(next);
        }));
      if (attempt.current !== current) return;
      setWaiting(undefined);
      await onConfirm(ready);
    });
  }

  async function cancelRequest() {
    const current = attempt.current;
    if (!current || cancelling.current) return;
    cancelling.current = true;
    const cancelled = await current.cancel();
    if (attempt.current !== current) return;
    if (cancelled) onRescan();
    else {
      setWaiting(undefined);
      setProblem({
        message:
          "Could not confirm cancellation. The request may still wait on your computer, in Settings, under Devices.",
        retry: false,
      });
    }
  }

  const service = new URL(code.service);
  return (
    <View
      accessibilityLabel="Confirm phone connection"
      style={[
        styles.sheet,
        waiting && styles.tall,
        { backgroundColor: colors.surfaceModal, paddingBottom: insets.bottom + 8 },
      ]}
      testID="pair-sheet"
    >
      <View style={[styles.grabber, { backgroundColor: colors.fgMuted }]} />
      <ScrollView contentContainerStyle={styles.sheetContent}>
        {waiting ? (
          <ApproveThere
            computer={waiting.computer}
            device={mobileDeviceLabel().name}
            code={waiting.code}
          />
        ) : (
          <>
            <Text accessibilityRole="header" className="text-title-lg font-bold text-fg">
              Connect to computer
            </Text>
            <View style={[styles.card, { backgroundColor: colors.fillStrong }]}>
              <Icon name="laptop-outline" size={20} color={colors.fgMuted} />
              <View style={styles.accountText}>
                <Text className="text-body font-semibold text-fg">
                  {review?.computer ?? "Computer"}
                  {review && !review.computerVerified ? " (from QR code)" : ""}
                </Text>
                <Text className="text-body text-fg-muted">
                  {review?.target.name ? `${review.target.name} · ${service.host}` : service.host}
                </Text>
              </View>
            </View>
            {review?.action === "Switch account and connect" && review.current && (
              <Text className="text-body text-fg-muted">
                {review.current.account} stays signed in on this phone.
              </Text>
            )}
          </>
        )}
        {problem && (
          <Callout tone="destructive" alert testID="pair-refused">
            {problem.message}
          </Callout>
        )}
      </ScrollView>
      {waiting && (!problem || problem.retry) ? (
        <Button full size="large" variant="ghost" onPress={() => void cancelRequest()}>
          Cancel
        </Button>
      ) : null}
      {problem && !problem.retry ? (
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
      ) : !waiting || problem ? (
        <Button full size="large" loading={working} onPress={confirm} testID="pair-confirm">
          {problem?.confirmName
            ? "Confirm Computer"
            : problem
              ? "Try again"
              : (review?.action ?? "Checking account")}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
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
  // The picture of the computer needs the room; the camera is off by then.
  tall: { maxHeight: "92%" },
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
