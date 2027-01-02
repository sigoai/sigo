import { useId } from "react";

import { InputGroup, InputGroupInput } from "../../ui/input-group.tsx";

interface Props {
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  disabled?: boolean;
  autoFocus?: boolean;
}

/** Keep the text as entered, including during IME composition. */
export function LarkUrlInput({ value, onChange, error, disabled, autoFocus }: Props) {
  const message = useId();
  return (
    <div className="flex w-full flex-col gap-1 text-left">
      <InputGroup className="h-12 sm:h-10">
        <InputGroupInput
          aria-label="Workspace URL"
          aria-describedby={error ? message : undefined}
          aria-invalid={error ? true : undefined}
          placeholder="sigo.sh/acme"
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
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
