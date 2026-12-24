import { Button } from "../../ui/index.ts";
import { PeekSheet } from "./peek-sheet.tsx";
import type { TerminalPeekTarget } from "./peek-slot.tsx";

// Nothing opens this yet; SIGO-1286 gives it its content.
export function TerminalPeek({ target, close }: { target: TerminalPeekTarget; close: () => void }) {
  const name = target.reference.terminalId;
  return (
    <PeekSheet
      slot="terminal-peek"
      label={`${name} peek`}
      width="fill"
      header={
        <>
          <h2 className="m-0 min-w-0 flex-1 truncate text-body font-semibold">{name}</h2>
          <Button type="button" variant="ghost" size="small" onClick={close}>
            Close
          </Button>
        </>
      }
    >
      {null}
    </PeekSheet>
  );
}
