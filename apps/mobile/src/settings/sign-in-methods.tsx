import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, Text, View } from "react-native";

import { LarkAddress } from "../account/lark-address.tsx";
import {
  addMethod,
  removeMethod,
  useSignInMethods,
  type Method,
} from "../account/sign-in-methods.ts";
import { PROVIDER_LABELS } from "../account/sign-in-problem.ts";
import { useVerifyWithLark } from "../account/use-verify-with-lark.ts";
import { Button, Sheet, useSheet } from "../ui/index.ts";
import { Group, Row } from "./settings-parts.tsx";

const label = (method: Method) =>
  method.provider === "lark" ? "Lark" : PROVIDER_LABELS[method.provider];

export function SignInMethods({ service, account }: { service: URL; account: string }) {
  const verifyWithLark = useVerifyWithLark();
  const query = useSignInMethods(service, account);
  const sheet = useSheet();
  const cache = useQueryClient();
  const [address, setAddress] = useState(false);
  const update = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey: ["service", service.origin] });
      await query.refetch();
    },
  });
  const data = query.data;
  if (!data || query.isError)
    return (
      <View className="gap-3 px-5 py-5">
        <Text className="text-body text-fg-muted">
          {query.isPending ? "Checking sign-in methods..." : "Check your connection and try again."}
        </Text>
        {!query.isPending && <Button onPress={() => void query.refetch()}>Try again</Button>}
      </View>
    );
  const only = data.methods.length <= 1;
  const canEdit = data.fresh && !update.isPending && !query.isFetching;
  const multipleLark = data.methods.filter((item) => item.provider === "lark").length > 1;
  const confirmationLabel = (method: Method) =>
    multipleLark && method.provider === "lark" && method.company?.trim()
      ? "Lark for " + method.company.trim()
      : label(method);
  function confirm(method: Method) {
    const others = data?.methods.filter((item) => item.id !== method.id).map(confirmationLabel);
    const impact = method.impacts.map(({ name }) => name).join(", ");
    Alert.alert(
      "Remove " + confirmationLabel(method) + "?",
      "You can still sign in with " +
        [...new Set(others)].join(", ") +
        ". " +
        (impact
          ? "Your access to " + impact + " pauses until you verify again."
          : "Your Bots and computers stay with you."),
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove " + label(method),
          style: "destructive",
          onPress: () => update.mutate(() => removeMethod(service, method)),
        },
      ],
    );
  }
  function add(action: () => Promise<unknown>) {
    sheet.cancel();
    update.mutate(action);
  }
  return (
    <>
      <Group
        first
        foot={
          !data.fresh
            ? "Sign in again to change your methods."
            : only
              ? "Add another method before you remove this one."
              : undefined
        }
      >
        {data.methods.map((method) => (
          <Row
            key={method.id}
            name={label(method)}
            under={method.company}
            value={only ? undefined : "Remove…"}
            onPress={!only && canEdit ? () => confirm(method) : undefined}
          />
        ))}
      </Group>
      <View className="gap-3 px-5 py-5">
        {data.ending?.map(({ name, removeAt }) => (
          <Text key={name} className="text-body text-fg-muted">
            Lark sign-in for {name} ends on {new Date(removeAt).toLocaleDateString()}. Add another
            way to sign in.
          </Text>
        ))}
        <Button
          full
          disabled={!canEdit}
          loading={update.isPending}
          onPress={() => {
            setAddress(false);
            void sheet.present();
          }}
        >
          Add method…
        </Button>
        {update.error && (
          <Text accessibilityRole="alert" className="text-body text-danger">
            {update.error.message}
          </Text>
        )}
      </View>
      <Sheet controller={sheet} testID="add-method">
        {address ? (
          <LarkAddress
            service={service}
            onClose={() => setAddress(false)}
            onLinked={() => {
              sheet.cancel();
              void query.refetch();
            }}
          />
        ) : (
          <View className="gap-3 px-5 py-5">
            <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
              Add a sign-in method
            </Text>
            <Text className="text-body text-fg-muted">
              Sign in with the account you want to add.
            </Text>
            {data.available.map((provider) => (
              <Button
                key={provider}
                full
                variant="secondary"
                onPress={() => add(() => addMethod(service, provider))}
              >
                Continue with {PROVIDER_LABELS[provider]}
              </Button>
            ))}
            {data.lark.map(({ id, name }) => (
              <Button
                key={id}
                full
                variant="secondary"
                onPress={() => add(() => verifyWithLark(service, { workspaceId: id, link: true }))}
              >
                Continue with Lark for {name}
              </Button>
            ))}
            {data.larkAddress && (
              <Button full variant="secondary" onPress={() => setAddress(true)}>
                Continue with Lark
              </Button>
            )}
            <Button full variant="ghost" onPress={sheet.cancel}>
              Cancel
            </Button>
          </View>
        )}
      </Sheet>
    </>
  );
}
