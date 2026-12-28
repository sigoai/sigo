import {
  CardActions,
  CardButton,
  CardCode,
  CardFooter,
  CardText,
  CardTitle,
  DecisionCardSurface,
} from "./decision-card-parts.tsx";

export interface BottomNoticeAction {
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean | undefined;
  /** Not the way on, or the way on is to wait: a gray button. */
  readonly second?: boolean | undefined;
}

/** What keeps a Bot from working, or what Sigo has to say, in the card above the message field (DeskBotChat board). */
export function BottomNotice({
  title,
  text,
  code,
  actions,
  "data-slot": slot,
}: {
  readonly title: string;
  readonly text?: string | undefined;
  /** Shown word for word, between the line and the buttons. */
  readonly code?: { readonly label: string; readonly text: string };
  /** The way on comes last. */
  readonly actions: readonly BottomNoticeAction[];
  readonly "data-slot"?: string;
}) {
  return (
    <DecisionCardSurface place="bottom" role="status" aria-label={title} data-slot={slot}>
      <CardTitle>{title}</CardTitle>
      {text && <CardText>{text}</CardText>}
      {code && <CardCode label={code.label}>{code.text}</CardCode>}
      {actions.length > 0 && (
        <CardFooter>
          <CardActions>
            {actions.map(({ label, run, disabled, second }) => (
              <CardButton
                key={label}
                tone={second ? "second" : "main"}
                disabled={disabled}
                onClick={run}
              >
                {label}
              </CardButton>
            ))}
          </CardActions>
        </CardFooter>
      )}
    </DecisionCardSurface>
  );
}
