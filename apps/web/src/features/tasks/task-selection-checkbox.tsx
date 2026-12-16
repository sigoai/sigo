import { Checkbox, cn } from "../../ui/index.ts";
import type { TaskSelectionToggle } from "./use-task-list-selection.ts";

export function TaskSelectionCheckbox({
  label,
  selection,
  visible,
  onFocus,
}: {
  readonly label: string;
  readonly selection: TaskSelectionToggle;
  readonly visible: boolean;
  readonly onFocus?: (() => void) | undefined;
}) {
  return (
    <Checkbox
      aria-label={label}
      checked={selection.checked}
      onClick={(event) => selection.toggle(event.shiftKey)}
      onFocus={onFocus}
      className={cn(
        "absolute start-2.5 z-1 m-0 p-0 focus-visible:opacity-100",
        !visible && "opacity-0 group-hover:opacity-100",
      )}
    />
  );
}
