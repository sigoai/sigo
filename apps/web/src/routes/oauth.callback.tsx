import { createFileRoute } from "@tanstack/react-router";

import { OAuthCallbackPage } from "../features/connectors/oauth-callback-page.tsx";

export const Route = createFileRoute("/oauth/callback")({
  component: OAuthCallbackPage,
});
