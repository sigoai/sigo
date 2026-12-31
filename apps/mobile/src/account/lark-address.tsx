import { workspaceAddressSchema } from "@sigo/workspaces/contract";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";

import { lastLarkAddressStore } from "../storage/preferences-storage.ts";
import { Button, Input, Sheet, useSheet } from "../ui/index.ts";
import { readStoredBearer } from "./account-client.ts";
import { LarkProblem, signInWithLark } from "./lark-login.ts";
import { dropSession, type NextAccount } from "./switch-account.ts";
import { useVerifyWithLark } from "./use-verify-with-lark.ts";

// IOSLarkLogin. Keep the entered address while the system browser is open.
export function LarkAddress({
  service,
  onClose,
  onSignIn,
  onLinked,
}: {
  service: URL;
  onClose: () => void;
  onSignIn?: (next: NextAccount) => void;
  onLinked?: () => void;
}) {
  const verifyWithLark = useVerifyWithLark();
  const [remembered] = useState(() => lastLarkAddressStore.getState()[service.origin]);
  const [address, setAddress] = useState(remembered?.address ?? "");
  const parsed = workspaceAddressSchema.safeParse(address);
  const login = useMutation({
    mutationFn: async (value: string) => {
      if (!onSignIn) {
        if (await verifyWithLark(service, { address: value, link: true })) onLinked?.();
        return;
      }
      const active = readStoredBearer(service);
      const next = await signInWithLark(service, { address: value });
      if (!next) return;
      if (active !== readStoredBearer(service)) {
        dropSession(service, next.session);
        throw new LarkProblem("Your account changed. Start again.");
      }
      lastLarkAddressStore.setState({
        ...lastLarkAddressStore.getState(),
        [service.origin]: { address: value, name: next.workspaceName ?? value },
      });
      onSignIn(next);
    },
  });
  const submit = () => {
    if (parsed.success && !login.isPending) login.mutate(parsed.data);
  };
  const problem =
    login.error instanceof LarkProblem
      ? login.error.message
      : login.isError
        ? "Check your connection and try again."
        : undefined;
  return (
    <View className="gap-3 px-5 py-5">
      <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
        {onSignIn ? "Sign in with Lark" : "Add Lark"}
      </Text>
      <Text className="text-body text-fg-muted">
        {remembered
          ? `You last signed in to ${remembered.name}. Use the same address or enter another.`
          : "Ask your Workspace Owner for the address."}
      </Text>
      <Text className="text-body text-fg">Workspace address</Text>
      <Input
        testID="lark-address"
        accessibilityLabel="Workspace address"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!login.isPending}
        value={address}
        onChangeText={(value) => {
          setAddress(value);
          login.reset();
        }}
        onSubmitEditing={submit}
        className="rounded-full bg-fill-key px-4 py-3 text-body text-fg"
      />
      {problem && (
        <Text accessibilityRole="alert" className="text-body text-danger">
          {problem}
        </Text>
      )}
      <Button full disabled={!parsed.success} loading={login.isPending} onPress={submit}>
        Continue with Lark
      </Button>
      <Button full variant="ghost" disabled={login.isPending} onPress={onClose}>
        Back
      </Button>
    </View>
  );
}

export function useLarkAddress(service: URL, onSignIn: (next: NextAccount) => void) {
  const sheet = useSheet<NextAccount>();
  return {
    open: async () => {
      const result = await sheet.present();
      if (result.status === "confirmed") onSignIn(result.value);
    },
    view: (
      <Sheet controller={sheet} testID="lark-sign-in-sheet">
        <LarkAddress service={service} onClose={sheet.cancel} onSignIn={sheet.confirm} />
      </Sheet>
    ),
  };
}
