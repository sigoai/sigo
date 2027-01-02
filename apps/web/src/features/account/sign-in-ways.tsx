import type { AccountProvider, SignInConflict } from "@sigo/accounts/contract";
import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";

import { Button, Skeleton } from "../../ui/index.ts";
import type { LarkPageProblem } from "../workspaces/workspace-lark-login-copy.ts";
import { signInHref } from "./account-api.ts";
import { saveReturnPath } from "./account-session.ts";
import { LarkMark } from "./brand-icons.tsx";
import { useLastLarkAddress } from "./lark-address.ts";
import { launchLark, LarkProblem } from "./lark-login.ts";
import { saveLastUsedProvider, useLastUsedProvider } from "./last-used-provider.ts";
import { leaveApp } from "./page-location.ts";
import { clearRefusedProvider, saveRefusedProvider } from "./refused-provider.ts";
import { PROVIDERS } from "./sign-in-providers.tsx";

interface Props {
  service: URL;
  providers: readonly AccountProvider[];
  pending: boolean;
  /** An existing Account refused the last sign-in (decision 0256). */
  conflict: SignInConflict | undefined;
  returnPath: string | undefined;
  /** Undefined where the Service has no Lark sign-in. */
  lark: { path: string; onEnterName: (failed?: LarkPageProblem) => void } | undefined;
}

/** The buttons of the sign-in page. Someone who came with Lark last time finds it first. */
export function SignInWays({ service, providers, pending, conflict, returnPath, lark }: Props) {
  const lastUsed = useLastUsedProvider(service);
  const remembered = useLastLarkAddress(service);
  const larkFirst = !!lark && !!remembered && lastUsed === "lark" && !conflict;
  // The ways that lead into the account come first.
  const isKnown = (provider: AccountProvider) => conflict?.methods.includes(provider) ?? false;
  const ways = providers.toSorted((a, b) => Number(isKnown(b)) - Number(isKnown(a)));
  const larkButton = lark && (
    <LarkButton service={service} address={remembered?.address} lastUsed={larkFirst} {...lark} />
  );
  return (
    <div className="flex flex-col gap-2">
      {pending && <Skeleton className="h-10 w-full rounded-capsule" />}
      {larkFirst && larkButton}
      {ways.map((provider) => {
        const { label, icon, ...usual } = PROVIDERS[provider];
        const filled = conflict?.methods.length
          ? isKnown(provider)
          : usual.variant === "primary" && !larkFirst;
        return (
          <Button
            key={provider}
            type="button"
            variant={filled ? "primary" : "secondary"}
            size="large"
            leftIcon={icon}
            className={
              filled
                ? "gap-2.5 text-body-lg font-semibold [&_svg]:size-4"
                : "gap-2.5 text-body-lg font-medium [&_svg]:size-4"
            }
            onClick={() => {
              saveLastUsedProvider(service, provider);
              if (conflict && isKnown(provider)) saveRefusedProvider(service, conflict.provider);
              else clearRefusedProvider(service);
              // OAuth leaves this origin and returns to Web home; save returnPath so guards restore it.
              saveReturnPath(service, returnPath);
              leaveApp(signInHref(service, provider));
            }}
          >
            <span>{label}</span>
            {!conflict && lastUsed === provider && <LastUsed filled={filled} />}
          </Button>
        );
      })}
      {!larkFirst && larkButton}
      {lark && remembered && (
        <div className="mt-2 flex flex-col items-center gap-1 text-center">
          <p className="m-0 text-body text-balance text-fg-muted">
            Lark signs you in to {remembered.name}.
          </p>
          <Button type="button" variant="ghost" size="large" onClick={() => lark.onEnterName()}>
            Use another Workspace
          </Button>
        </div>
      )}
    </div>
  );
}

function LarkButton({
  service,
  address,
  lastUsed,
  path,
  onEnterName,
}: NonNullable<Props["lark"]> & {
  service: URL;
  address: string | undefined;
  lastUsed: boolean;
}) {
  const { mutate, reset, isPending } = useMutation({
    mutationFn: async (known: string) => {
      saveReturnPath(service, path);
      leaveApp(await launchLark(service, { address: known }, path));
    },
    onError: (error) => onEnterName(error instanceof LarkProblem ? error.code : "offline"),
  });
  useEffect(() => {
    // Back from Lark, the browser may show this page as it was left.
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, [reset]);
  return (
    <Button
      type="button"
      variant="secondary"
      size="large"
      leftIcon={<LarkMark />}
      className="gap-2 text-body-lg font-medium sm:gap-2.5 [&_img]:size-4.5"
      loading={isPending}
      onClick={() => (address ? mutate(address) : onEnterName())}
    >
      <span>Continue with Lark</span>
      {lastUsed && <LastUsed filled={false} />}
    </Button>
  );
}

function LastUsed({ filled }: { filled: boolean }) {
  return (
    <span
      className={
        filled
          ? "inline-flex h-5 items-center rounded-capsule bg-fg-on-primary/15 px-2 text-caption font-medium text-fg-on-primary"
          : "sm:ring-hairline inline-flex h-5 items-center rounded-capsule text-caption font-medium text-fg-muted sm:bg-surface-card sm:px-2 sm:ring-line"
      }
    >
      Last used
    </span>
  );
}
