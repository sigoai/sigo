import { createFileRoute } from "@tanstack/react-router";

import { OAuthCallbackPage } from "../features/connectors/oauth-callback-page.tsx";

function OAuthCallbackRoute() {
  return <OAuthCallbackPage localEnvironmentId={undefined} />;
}

export const Route = createFileRoute("/oauth/callback")({
  component: OAuthCallbackRoute,
});
