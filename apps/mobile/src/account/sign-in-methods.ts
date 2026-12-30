import {
  SIGN_IN_METHODS_PATH,
  signInMethodsSchema,
  methodLaunchSchema,
  type AccountProvider,
  type SignInMethodsList,
} from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Alert } from "react-native";

import { larkSuggestionStore } from "../storage/preferences-storage.ts";
import { readStoredBearer } from "./account-client.ts";
import { isOfficial } from "./service-choice.ts";

export type Method = SignInMethodsList["methods"][number];

async function request(service: URL, method: string, body?: object, signal?: AbortSignal) {
  const bearer = readStoredBearer(service);
  if (!bearer || (method === "POST" && !isOfficial(service)))
    throw new Error("Sign in again to manage your methods.");
  const response = await fetch(new URL(SIGN_IN_METHODS_PATH, service), {
    method,
    headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
    redirect: "error",
    ...(signal && { signal }),
    ...(body && { body: JSON.stringify(body) }),
  });
  if (bearer !== readStoredBearer(service)) throw new Error("Your account changed. Try again.");
  if (response.status === 404 && method === "GET") return null;
  if (response.status === 409)
    throw new Error("Your methods changed. Review the list and try again.");
  if (response.status === 403) throw new Error("Sign in again to change a method.");
  if (!response.ok) throw new Error("Check your connection and try again.");
  return response;
}

export function useSignInMethods(service: URL, account?: string) {
  return useQuery({
    queryKey: [...accountQueryKeys.session(service.origin), "methods", account],
    enabled: !!account,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await request(service, "GET", undefined, signal);
      if (!result) return null;
      const methods = signInMethodsSchema.parse(await result.json());
      return isOfficial(service) ? methods : { ...methods, available: [] };
    },
  });
}

export function useLarkSuggestion(service: URL, account: string | undefined, open: () => void) {
  const query = useSignInMethods(service, account);
  const origin = service.origin;
  const warning = query.data?.ending
    ?.map(
      ({ name, removeAt }) =>
        "Lark sign-in for " + name + " ends on " + new Date(removeAt).toLocaleDateString() + ".",
    )
    .join("\n");
  useEffect(() => {
    if (!account || !warning) return;
    Alert.alert(
      "Add another way to sign in",
      warning + "\nAdd another way to keep access to your account.",
      [
        { text: "Later", style: "cancel" },
        { text: "Sign-in methods", onPress: open },
      ],
    );
  }, [account, origin, warning, open]);
  useEffect(() => {
    if (warning) return;
    if (!account || !query.data || query.data.methods.length !== 1) return;
    const [method] = query.data.methods;
    if (method?.provider !== "lark") return;
    const previous = larkSuggestionStore.getState();
    const shown = previous[origin] ?? [];
    if (shown.includes(account)) return;
    larkSuggestionStore.setState({ ...previous, [origin]: [...shown, account] });
    Alert.alert(
      "Add another way to sign in",
      "Keep access to your account if you leave " +
        (method.company ?? "your company") +
        " or lose your Lark account.",
      [
        { text: "Later", style: "cancel" },
        { text: "Add method", onPress: open },
      ],
    );
  }, [account, query.data, origin, open, warning]);
}

export async function removeMethod(service: URL, method: Method) {
  await request(service, "DELETE", { id: method.id, impacts: method.impacts.map(({ id }) => id) });
}

export async function addMethod(service: URL, provider: AccountProvider) {
  const response = await request(service, "POST", { provider, mobile: true });
  const { launch } = methodLaunchSchema.parse(await response?.json());
  const url = new URL(launch);
  if (url.origin !== service.origin || url.pathname !== SIGN_IN_METHODS_PATH + "/launch")
    throw new Error("Could not open the browser. Try again.");
  const { openAuthSessionAsync } = await import("expo-web-browser");
  const result = await openAuthSessionAsync(url.href, "sigo://lark-method", {
    preferEphemeralSession: true,
  });
  if (result.type !== "success") return;
  const target = new URL(result.url);
  if (target.protocol !== "sigo:" || target.host !== "lark-method")
    throw new Error("Try adding this method again.");
  const status = target.searchParams.get("methodResult");
  if (status === "identity_taken")
    throw new Error(
      "This account belongs to another account in Sigo. Switch accounts or use another one.",
    );
  if (status !== "added" && status !== "email_taken")
    throw new Error("Sign in again to add this method.");
}
