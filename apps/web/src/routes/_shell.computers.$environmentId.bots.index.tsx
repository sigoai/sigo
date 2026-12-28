import { createFileRoute } from "@tanstack/react-router";

import { botLink } from "../features/bots/bot-links.ts";
import { FirstBotPage } from "../features/bots/first-bot-page.tsx";

/** The Bot that the first message makes (`/computers/$environmentId/bots`, ADR-0118). */
function FirstBotRoutePage() {
  const { environmentId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-surface-ground text-fg">
      <FirstBotPage
        key={environmentId}
        environmentId={environmentId}
        onBot={(bot) => void navigate({ ...botLink(bot.environmentId, bot.id), replace: true })}
      />
    </div>
  );
}

export const Route = createFileRoute("/_shell/computers/$environmentId/bots/")({
  component: FirstBotRoutePage,
});
