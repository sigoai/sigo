import { Link } from "@tanstack/react-router";

import {
  Alert,
  AlertDescription,
  buttonVariants,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
} from "../../ui/index.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { workbenchLink } from "../workbench/workbench-links.ts";

/** Targeted terminal cannot be opened: invalid link or no longer exists. Offers a link back to the computer workbench instead of a blank screen. */
export function TerminalLinkError() {
  const { environmentId } = useWorkbench();
  return (
    <Card asChild>
      <section aria-labelledby="terminal-unavailable-heading" data-slot="terminal-unavailable">
        <CardHeader>
          <CardTitle>
            <h1 id="terminal-unavailable-heading">Terminal unavailable</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          <Alert variant="destructive">
            <AlertDescription>Terminal link is no longer valid.</AlertDescription>
          </Alert>
          {/* Global `a` accent color overrides button text color; explicitly apply button foreground and remove underline. */}
          <Link
            {...workbenchLink(environmentId)}
            className={cn(
              buttonVariants({ variant: "primary" }),
              "text-fg-on-primary! no-underline",
            )}
          >
            Back to workbench
          </Link>
        </CardContent>
      </section>
    </Card>
  );
}
