import { Globe2 } from "lucide-react";

import { buttonVariants, cn } from "../../ui/index.ts";

const removalDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function ExplainerPublicRemoval({
  removedAt,
  audienceName,
}: {
  removedAt: number;
  audienceName: string | undefined;
}) {
  return (
    <div className="flex items-start gap-2.5 border-t border-line pt-3">
      <span className="grid size-8 shrink-0 place-content-center rounded-inner bg-fill-regular text-fg-muted">
        <Globe2 className="size-4" aria-hidden="true" />
      </span>
      <div className="grid min-w-0 flex-1 gap-2">
        <div>
          <div className="font-medium">Public link</div>
          <p className="m-0 text-label leading-4.5 text-fg-muted">
            Turned off by Sigo on {removalDate.format(removedAt)}
          </p>
        </div>
        <div className="flex items-center gap-3" role="status">
          <p className="m-0 flex-1 text-label leading-4.5 text-fg-muted">
            {audienceName
              ? `It was reported. Your page and ${audienceName} are not affected.`
              : "It was reported. Your private page is still available."}
          </p>
          <a
            className={cn(
              buttonVariants({ size: "small", variant: "secondary" }),
              "text-fg! no-underline",
            )}
            href="mailto:forsigner@gmail.com?subject=Public%20Explainer%20takedown"
          >
            Contact us
          </a>
        </div>
      </div>
    </div>
  );
}
