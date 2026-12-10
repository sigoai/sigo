import { useEndAccountSession } from "@sigo/accounts/headless";
import { useNavigate } from "@tanstack/react-router";

import {
  Alert,
  AlertDescription,
  Avatar,
  AvatarFallback,
  AvatarImage,
  Button,
  cn,
} from "../../ui/index.ts";
import { signOut } from "./account-api.ts";
import { SigoMark } from "./brand-icons.tsx";

// Shared chrome for account pages: brand mark, account avatar with initial fallback, signed-in account with sign-out (WebEnvironments board header), and line icons.

export function Brand() {
  return (
    <span className="flex items-center gap-2.5 text-body-lg font-semibold">
      <SigoMark />
      Sigo
    </span>
  );
}

const AVATAR_SIZE_CLASS = {
  xs: "size-5",
  sm: undefined,
  md: "size-9",
  xl: "size-13",
} as const;

const AVATAR_FALLBACK_CLASS = {
  xs: "bg-surface-card text-caption",
  sm: "bg-fill-regular text-caption",
  md: "bg-fill-strong text-body-lg",
  xl: "bg-fill-strong text-headline",
} as const;

/** Circular account avatar: renders OAuth photo when available, falling back to the account's first initial. */
export function AccountAvatar({
  name,
  image,
  size = "sm",
}: {
  name: string;
  image?: string | null | undefined;
  size?: "xs" | "sm" | "md" | "xl";
}) {
  const initial = name.trim().slice(0, 1).toUpperCase() || "?";
  const photo = typeof image === "string" && image.length > 0 ? image : undefined;
  return (
    <Avatar
      aria-hidden="true"
      size={size === "xs" || size === "sm" ? "sm" : "lg"}
      className={cn(AVATAR_SIZE_CLASS[size])}
    >
      {photo && <AvatarImage src={photo} alt="" className="object-cover" />}
      <AvatarFallback className={cn("font-semibold text-fg", AVATAR_FALLBACK_CLASS[size])}>
        {initial}
      </AvatarFallback>
    </Avatar>
  );
}

export function AccountHeader({
  service,
  name,
  image,
}: {
  service: URL;
  name: string;
  image?: string | null | undefined;
}) {
  const navigate = useNavigate();
  const leave = useEndAccountSession(
    service.origin,
    () => signOut(service),
    () => navigate({ to: "/login" }),
  );
  return (
    <>
      <header>
        <Brand />
        <span className="flex-1" />
        <span className="flex items-center gap-2 text-body-sm font-normal text-fg-muted">
          <AccountAvatar name={name} image={image} size="sm" />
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
