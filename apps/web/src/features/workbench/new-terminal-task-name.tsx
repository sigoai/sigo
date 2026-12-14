import { Input, Label } from "../../ui/index.ts";

// Task name section of the New terminal dialog: optional label the agent updates itself.

export function NewTerminalTaskName({ inputId }: { inputId: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId} className="text-label font-medium text-fg-muted">
        Task name{" "}
        <span className="font-normal text-fg-subtle">optional; the agent updates it itself</span>
      </Label>
      <Input
        id={inputId}
        name="name"
        maxLength={100}
        placeholder="e.g. SIGO-23 implementation"
        autoComplete="off"
        className="h-8.5 border-0 px-3.5 text-body focus-within:ring-2 focus-within:ring-line-focus"
      />
    </div>
  );
}
