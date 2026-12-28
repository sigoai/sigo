import { computerLabel } from "@sigo/bots/contract";
import type { Ref } from "react";

import { Button } from "./button.tsx";
import {
  CardHeader,
  CardText,
  CardTitle,
  CardWayOut,
  DecisionCardSurface,
  type NeedsYouPlace,
} from "./decision-card-parts.tsx";

/** In the place of a decision card over the page: it is settled, or it could not be read. */
export function DecisionCardNote({
  place,
  title,
  text,
  onRetry,
  ref,
}: {
  readonly place: NeedsYouPlace;
  readonly title?: string | undefined;
  readonly text: string;
  readonly onRetry?: (() => void) | undefined;
  readonly ref?: Ref<HTMLElement> | undefined;
}) {
  return (
    <DecisionCardSurface
      ref={ref}
      place="needsYou"
      tabIndex={-1}
      aria-label={title ?? "Task"}
      data-slot="decision-card-note"
    >
      <CardHeader place={place} what={computerLabel(place.computer)} waiting="" />
      {title && <CardTitle>{title}</CardTitle>}
      <div role="status">
        <CardText>{text}</CardText>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <CardWayOut place={place} />
        {onRetry && (
          <Button type="button" size="small" variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    </DecisionCardSurface>
  );
}
