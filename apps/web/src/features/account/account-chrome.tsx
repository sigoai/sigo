import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { Alert, AlertDescription, Button } from "../../ui/index.ts";
import { signOut } from "./account-api.ts";
import { accountSessionQuery } from "./account-session.ts";
import { SigoMark } from "./brand-icons.tsx";

// Shared chrome for account pages: brand mark, signed-in account with sign-out (WebEnvironments board header), and line icons.

export function Brand() {
  return (
    <span className="flex items-center gap-2.5 text-body-lg font-semibold">
      <SigoMark />
      Sigo
    </span>
  );
}

export function AccountHeader({ service, name }: { service: URL; name: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const leave = useMutation({
    mutationFn: () => signOut(service),
    onSuccess: async () => {
      client.setQueryData(accountSessionQuery(service).queryKey, null);
      await navigate({ to: "/login" });
    },
  });
  return (
    <>
      <header>
        <Brand />
        <span className="flex-1" />
        <span className="flex items-center gap-2 text-body-sm font-normal text-fg-muted">
          <span
            aria-hidden="true"
            className="grid size-6 place-items-center rounded-capsule bg-fill-regular text-caption font-semibold text-fg"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
          {name}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="small"
          loading={leave.isPending}
          onClick={() => leave.mutate()}
        >
          Sign out
        </Button>
      </header>
      {leave.isError && (
        <Alert variant="destructive-banner">
          <AlertDescription>Failed to sign out. Please try again.</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** Account icon using a portrait circle (design decision: gear for settings, portrait circle for account). */
export function AccountIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.5" />
      <circle cx="8" cy="6.5" r="2.2" />
      <path d="M3.8 12.6c.9-1.6 2.4-2.4 4.2-2.4s3.3.8 4.2 2.4" />
    </svg>
  );
}

/** Signed-out placeholder silhouette shared between Settings nav account card and Not Signed In header (DeskDevices / DeskSettingsNav). */
export function PlaceholderUserIcon({
  size,
  strokeWidth,
  className,
}: {
  size: number;
  strokeWidth: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      aria-hidden="true"
      className={className}
    >
      <circle cx="8" cy="5.5" r="2.6" />
      <path d="M2.8 13.6c.9-2.2 2.8-3.4 5.2-3.4s4.3 1.2 5.2 3.4" />
    </svg>
  );
}

export function LaptopIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      className={className}
      aria-hidden="true"
    >
      <rect x="2.5" y="3" width="11" height="7.5" rx="1.2" />
      <path d="M1 13h14" />
    </svg>
  );
}

export function LockIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      className="mt-0.5 flex-none"
      aria-hidden="true"
    >
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}
