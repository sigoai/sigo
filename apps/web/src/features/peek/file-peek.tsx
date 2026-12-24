import { Button } from "../../ui/index.ts";
import { PeekSheet } from "./peek-sheet.tsx";
import type { FilePeekTarget } from "./peek-slot.tsx";

// Nothing opens this yet; SIGO-1285 gives it its content.
export function FilePeek({ target, close }: { target: FilePeekTarget; close: () => void }) {
  const name = target.reference.path;
  return (
    <PeekSheet
      slot="file-peek"
      label={`${name} peek`}
      width="page"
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
