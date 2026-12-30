import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { larkAvailable, LarkProblem, signInWithLark } from "../account/lark-login.ts";
import type { NextAccount } from "../account/switch-account.ts";
import { useVerifyWithLark } from "../account/use-verify-with-lark.ts";
import type {
  MobileWorkspaceJoinState,
  MobileWorkspaceJoinTarget,
  MobileJoinViewerSummary,
} from "./workspace-join-state.ts";

export function useLarkJoin({
  service,
  target,
  viewer,
  onLarkSignIn,
  setFeedback,
  setVerificationRequired,
  refetchPreview,
}: {
  service: URL;
  target: MobileWorkspaceJoinTarget;
  viewer: MobileJoinViewerSummary | undefined;
  onLarkSignIn: ((next: NextAccount) => Promise<void>) | undefined;
  setFeedback: (message: string | null) => void;
  setVerificationRequired: (required: boolean) => void;
  refetchPreview: () => Promise<void>;
}) {
  const verifyWithLark = useVerifyWithLark();
  const [verifying, setVerifying] = useState(false);
  const lark = useQuery({
    queryKey: ["lark-login", service.origin, target.kind === "token" && target.token],
    enabled: !!onLarkSignIn && !viewer && target.kind === "token",
    retry: false,
    queryFn: () => target.kind === "token" && larkAvailable(service, target.token),
  });
  async function continueWithLark(state: MobileWorkspaceJoinState) {
    setVerifying(true);
    setFeedback(null);
    try {
      if (state.kind === "signedOut" && target.kind === "token") {
        const next = await signInWithLark(service, { token: target.token });
        if (next) await onLarkSignIn?.(next);
        else setFeedback("You cancelled sign-in. Try again or choose another way.");
      } else if ("workspace" in state) {
        const verified = await verifyWithLark(
          service,
          target.kind === "token"
            ? { token: target.token, verify: true }
            : { workspaceId: state.workspace.id },
        );
        if (verified) setVerificationRequired(false);
        else setFeedback("You cancelled verification. Continue with Lark to try again.");
      }
      await refetchPreview();
    } catch (error) {
      setFeedback(
        error instanceof LarkProblem
          ? error.message
          : "Check your connection and continue with Lark again.",
      );
    } finally {
      setVerifying(false);
    }
  }

  return { available: lark.data, verifying, continueWithLark };
}
