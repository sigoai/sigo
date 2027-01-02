import { readLarkInput } from "@sigo/workspaces/contract";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";

import { lastLarkAddressStore } from "../storage/preferences-storage.ts";
import { Button, Input, Sheet, useSheet } from "../ui/index.ts";
import { accountApi } from "./account-api.ts";
import { readStoredBearer } from "./account-client.ts";
import { LarkProblem, larkUrlProblem, signInWithLark } from "./lark-login.ts";
import { officialService } from "./service-choice.ts";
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
  const login = useMutation({
    mutationFn: async (input: string) => {
      // Only a pasted link needs the Service's registered Web origin.
      const probe = input.includes("/") ? await accountApi(service).probe() : undefined;
      if (probe && !probe.ok) throw new LarkProblem("Check your connection and try again.");
      const value = readLarkInput(input, service, probe?.metadata.web, officialService);
      if (!value) throw new LarkProblem(larkUrlProblem);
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
    if (address.trim() && !login.isPending) login.mutate(address);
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
          ? `You last signed in to ${remembered.name}. Continue or enter another Workspace URL.`
          : "Enter the Workspace URL from Workspace settings > General or paste the sign-in link."}
      </Text>
      <Text className="text-body text-fg">Workspace URL</Text>
      <Input
        testID="lark-address"
        accessibilityLabel="Workspace URL"
        placeholder="sigo.sh/acme"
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
      <Button full disabled={!address.trim()} loading={login.isPending} onPress={submit}>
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
