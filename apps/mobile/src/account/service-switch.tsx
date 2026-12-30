import { readServiceAddress } from "@sigo/relay/contract";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Button, Field, FieldError } from "../ui/index.ts";
import { accountApi, type ServiceProbe } from "./account-api.ts";
import { isOfficial, officialService } from "./service-choice.ts";
import type { ServiceProblem } from "./use-account.ts";

// The server at the foot of the sign-in page (board IOSStateEmpty): opens an input for a self-hosted Service address,
// validates via `/.well-known/sigo` before switching, and stays on the current Service with an error message on failure.

type ChoiceProblem = ServiceProblem | { ok: false; reason: "invalid_address" };

/** User-facing explanation when the Service address or server configuration has an error. */
export function serviceProblemText(problem: ChoiceProblem): string {
  switch (problem.reason) {
    case "invalid_address":
      return "Service address must start with https:// and have no path.";
    case "unreachable":
      return "Could not reach this address. Check the URL and your network.";
    case "not_sigo":
      return "This address is not a Sigo service.";
    case "unsupported_version":
      return "This server is newer than the app. Update the app and try again.";
    case "origin_mismatch":
      return `This server declares ${new URL(problem.declared).host}, which does not match the address entered. Check its SIGO_SERVICE_ORIGIN.`;
    case "web_not_allowed":
      // Mobile does not enforce web origins; kept for exhaustive union handling.
      return "This server does not allow signing in from here.";
    case "no_providers":
      return "This server has no sign-in methods configured.";
  }
}

/** Checks that a Service is usable before the app switches to it. */
export function probeService(service: URL): Promise<ServiceProbe> {
  return accountApi(service)
    .probe()
    .catch((): ServiceProblem => ({
      ok: false,
      reason: "unreachable",
    }));
}

async function chooseService(input: string): Promise<URL | ChoiceProblem> {
  const service = readServiceAddress(input);
  if (!service) return { ok: false, reason: "invalid_address" };
  const probe = await probeService(service);
  return probe.ok ? service : probe;
}

export const SERVICE_NOT_SAVED = "Could not save this server on the phone. Try again.";

/** Validates the entered Service address and passes it to onChoose, which returns whether it was saved. */
export function ServiceForm({
  onChoose,
  onCancel,
}: {
  onChoose: (service: URL) => boolean;
  onCancel?: () => void;
}) {
  const [address, setAddress] = useState("");
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<ChoiceProblem>();
  const [notSaved, setNotSaved] = useState(false);

  function submit() {
    if (checking) return;
    setChecking(true);
    setProblem(undefined);
    setNotSaved(false);
    void chooseService(address).then((result) => {
      setChecking(false);
      if (!(result instanceof URL)) setProblem(result);
      else if (!onChoose(result)) setNotSaved(true);
    });
  }

  return (
    <View style={styles.form}>
      <Field
        label="Service address"
        accessibilityLabel="Service address"
        mono={false}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        value={address}
        onChangeText={setAddress}
        onSubmitEditing={submit}
      />
      {problem && <FieldError testID="service-problem">{serviceProblemText(problem)}</FieldError>}
      {notSaved && <FieldError testID="service-not-saved">{SERVICE_NOT_SAVED}</FieldError>}
      <View style={styles.buttons}>
        {onCancel && (
          <Button variant="ghost" onPress={onCancel}>
            Cancel
          </Button>
        )}
        <Button disabled={!address.trim()} loading={checking} onPress={submit}>
          Connect
        </Button>
      </View>
    </View>
  );
}

/** A choice that few people need, as plain text at the foot of a page. */
export function QuietButton({
  label,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="min-h-[44px] items-center justify-center px-[20px] active:opacity-60"
      testID={testID}
    >
      <Text className="text-center text-body text-fg-muted">{label}</Text>
    </Pressable>
  );
}

/** Which server this is. It opens the form that chooses another one. */
export function ServiceSwitch({
  service,
  onChange,
}: {
  service: URL;
  onChange: (service: URL) => boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [notSaved, setNotSaved] = useState(false);
  const official = isOfficial(service);
  const fallback = official ? undefined : officialService;
  if (!editing)
    return (
      <QuietButton
        label={official ? "Use self-hosted server" : `Server · ${service.host}`}
        onPress={() => {
          setNotSaved(false);
          setEditing(true);
        }}
        testID="service-switch"
      />
    );
  function choose(next: URL): boolean {
    const saved = onChange(next);
    if (saved) setEditing(false);
    return saved;
  }
  return (
    <View className="pt-[16px]">
      <ServiceForm onChoose={choose} onCancel={() => setEditing(false)} />
      {fallback && (
        <QuietButton
          label="Use Sigo's own server"
          onPress={() => setNotSaved(!choose(fallback))}
          testID="service-official"
        />
      )}
      {notSaved && <FieldError testID="service-not-saved">{SERVICE_NOT_SAVED}</FieldError>}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 10 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
