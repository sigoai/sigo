import { createFileRoute } from "@tanstack/react-router";

import { OAuthCallbackPage } from "../features/connectors/oauth-callback-page.tsx";

function OAuthCallbackRoute() {
  const { local } = Route.useRouteContext();
  return <OAuthCallbackPage localEnvironmentId={local?.environmentId} />;
}

export const Route = createFileRoute("/oauth/callback")({
  component: OAuthCallbackRoute,
});
