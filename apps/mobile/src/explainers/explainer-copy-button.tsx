import { Button, useCopy } from "../ui/index.ts";

/** Text button that copies `value` and shows on itself whether the copy landed. */
export function ExplainerCopyButton({
  value,
  copied,
  accessibilityLabel,
  children,
}: {
  readonly value: string;
  readonly copied: string;
  readonly accessibilityLabel?: string;
  readonly children: string;
}) {
  const { copy, isCopied, error } = useCopy();
  const result = isCopied(value) ? copied : error === value ? "Could not copy" : undefined;
  return (
    <Button
      variant="ghost"
      accessibilityLabel={result ?? accessibilityLabel ?? children}
      onPress={() => copy(value)}
    >
      {result ?? children}
    </Button>
  );
}
