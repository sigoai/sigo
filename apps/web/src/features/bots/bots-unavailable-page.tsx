import type { BotsProblem } from "@sigo/bots/headless";
import { useNavigate } from "@tanstack/react-router";

import { Button, EmptyPage } from "../../ui/index.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { settingsLink } from "../settings/settings-links.ts";

/**
 * The page of Bots while their computer answers without them (DeskNavigation, `bots=unavailable|needsFix`). It goes
 * by itself once they work again.
 */
export function BotsUnavailablePage({
  environmentId,
  computerName,
  problem,
  onRetry,
}: {
  readonly environmentId: string;
  readonly computerName: string;
  readonly problem: BotsProblem;
  readonly onRetry: () => void;
}) {
  const navigate = useNavigate();
  const workbench = useEnvironmentContext();
  // Settings of Desktop fix the data of the computer that it runs on.
  const fixHere =
    problem === "needsFix" && workbench.local && workbench.environmentId === environmentId;
  let detail = "Your terminals are not affected.";
  if (problem === "needsFix" && !fixHere) detail = `Run sigo doctor on ${computerName} to fix it.`;
  if (problem === "needsUpdate") detail = `Update Sigo on ${computerName} to use them.`;
  return (
    <EmptyPage art="power" title="Bots unavailable" detail={detail} alert>
      {fixHere ? (
        <Button variant="primary" onClick={() => void navigate(settingsLink("general"))}>
          Open Settings
        </Button>
      ) : (
        <Button variant="primary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </EmptyPage>
  );
}
