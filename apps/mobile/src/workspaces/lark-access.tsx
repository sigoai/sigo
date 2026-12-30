import { workspaceIdSchema } from "@sigo/workspaces/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { z } from "zod";

import { readStoredBearer } from "../account/account-client.ts";
import { LarkProblem, verifyWithLark } from "../account/lark-login.ts";
import { Button } from "../ui/index.ts";

const access = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  company: z.string(),
  deadline: z.int(),
  status: z.enum(["pending", "paused"]),
  removed: z.boolean().optional(),
});
export type LarkAccess = z.infer<typeof access>;

export function useLarkAccess(service: URL, enabled: boolean) {
  return useQuery({
    queryKey: [...workspacesQueryKeys.scope(service.origin), "lark-access"],
    enabled,
    retry: false,
    refetchInterval: 15_000,
    queryFn: async ({ signal }) => {
      const bearer = readStoredBearer(service);
      if (!bearer) return [];
      const response = await fetch(new URL("/v1/lark/access", service), {
        headers: { Authorization: "Bearer " + bearer },
        signal,
        redirect: "error",
      });
      if (response.status === 404) return [];
      if (!response.ok) throw new Error("Could not check access.");
      return z.object({ workspaces: z.array(access) }).parse(await response.json()).workspaces;
    },
  });
}

export function LarkAccessNotice({
  service,
  workspaceId,
  item,
  onVerified,
}: {
  service: URL;
  workspaceId: string;
  item?: LarkAccess | undefined;
  onVerified?: () => void;
}) {
  const cache = useQueryClient();
  const verify = useMutation({
    mutationFn: () => verifyWithLark(service, { workspaceId }),
    onSuccess: async (verified) => {
      if (!verified) return;
      await cache.invalidateQueries({ queryKey: workspacesQueryKeys.scope(service.origin) });
      onVerified?.();
    },
  });
  const pending = item?.status === "pending";
  const date =
    item &&
    new Date(item.deadline).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const reason = item?.removed
    ? "You removed your Lark sign-in method."
    : date
      ? "You missed the " + date + " deadline."
      : "Your Workspace requires Lark verification.";
  const problem =
    verify.error instanceof LarkProblem
      ? verify.error.message
      : verify.isError
        ? "Lark could not verify you. Check your connection or ask the Owner to check the app."
        : verify.data === false
          ? "You cancelled verification. Continue with Lark to try again."
          : undefined;
  return (
    <View className="gap-3 py-3">
      <Text accessibilityRole="header" className="text-title font-semibold text-fg">
        {pending
          ? "Verify with Lark by " + date
          : "Your access to " + (item?.name ?? "this Workspace") + " is paused"}
      </Text>
      <Text className="text-body text-fg-muted">
        {pending
          ? "Verify with " + item.company + " in Lark to keep access to " + item.name + "."
          : reason +
            " Verify " +
            (item ? "with " + item.company + " " : "") +
            "in Lark to get back in."}
      </Text>
      {problem && (
        <Text accessibilityRole="alert" className="text-body text-danger">
          {problem}
        </Text>
      )}
      <Button
        testID="continue-with-lark"
        loading={verify.isPending}
        onPress={() => verify.mutate()}
      >
        Continue with Lark
      </Button>
    </View>
  );
}
