import type { LarkTarget } from "@sigo/workspaces/contract";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "react-native";

import { verifyWithLark } from "./lark-login.ts";

export function useVerifyWithLark() {
  const queries = useQueryClient();
  return async (service: URL, target: LarkTarget) => {
    const result = await verifyWithLark(service, target);
    if (typeof result === "boolean") return result;
    const changeAccount = async () => {
      const next = await result.changeAccount();
      const { switchAccount } = await import("./switch-account.ts");
      await switchAccount(queries, { service, next });
    };
    Alert.alert(
      "Lark is already linked",
      "This Lark account belongs to " + result.name + ". Switch to that account to use it.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Switch account",
          onPress: () =>
            void changeAccount().catch(() =>
              Alert.alert(
                "Could not switch accounts",
                "Continue with Lark again to switch accounts.",
              ),
            ),
        },
      ],
    );
    return false;
  };
}
