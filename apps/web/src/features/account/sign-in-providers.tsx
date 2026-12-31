import type { AccountProvider } from "@sigo/accounts/contract";
import type { ReactNode } from "react";

import { AppleMark, GitHubMark, GoogleMark } from "./brand-icons.tsx";

export const PROVIDERS = {
  github: { label: "Continue with GitHub", icon: <GitHubMark />, variant: "primary" },
  google: { label: "Continue with Google", icon: <GoogleMark />, variant: "secondary" },
  // Offered on Web when the service has Apple configured.
  apple: { label: "Continue with Apple", icon: <AppleMark />, variant: "secondary" },
} as const satisfies Record<
  AccountProvider,
  { label: string; icon: ReactNode; variant: "primary" | "secondary" }
>;
