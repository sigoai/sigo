import { useId } from "react";

import { InputGroup, InputGroupAddon, InputGroupInput } from "../../ui/input-group.tsx";
import { larkLinkStart, typedLarkName } from "./lark-link.ts";

interface Props {
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  disabled?: boolean;
  autoFocus?: boolean;
}

/** A sign-in link with its start filled in. Typing a name or pasting the whole link both work. */
export function LarkNameInput({ value, onChange, error, disabled, autoFocus }: Props) {
  const start = useId();
  const message = useId();
  return (
    <div className="flex w-full flex-col gap-1 text-left">
      <InputGroup className="h-10">
        <InputGroupAddon id={start} align="prefix">
          {larkLinkStart()}
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Workspace name"
          aria-describedby={error ? start + " " + message : start}
          aria-invalid={error ? true : undefined}
          placeholder="workspace-name"
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          // An input method is still composing: changing its text would break the candidate.
          onChange={(event) =>
            onChange(
              event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing
                ? event.target.value
                : typedLarkName(event.target.value),
            )
          }
          onCompositionEnd={(event) => onChange(typedLarkName(event.currentTarget.value))}
        />
      </InputGroup>
      {error && (
        <p id={message} role="alert" className="m-0 text-label leading-4.5 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
