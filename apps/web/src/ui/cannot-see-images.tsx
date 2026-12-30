import { cannotSeeImages } from "@sigo/bots/contract";

/** Helper text with the way out, above the message field and under a message (decision 0237). */
export function CannotSeeImages({
  botName,
  onChangeModel,
}: {
  readonly botName: string;
  readonly onChangeModel: () => void;
}) {
  return (
    <>
      <span>{cannotSeeImages(botName)}</span>
      <button
        type="button"
        onClick={onChangeModel}
        className="h-6 flex-none cursor-pointer rounded-capsule border-0 bg-fill-regular px-2.5 text-label font-medium whitespace-nowrap text-fg outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        Change model
      </button>
    </>
  );
}
