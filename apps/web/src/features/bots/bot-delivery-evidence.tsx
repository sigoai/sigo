import {
  basisText,
  changesText,
  changeText,
  fileText,
  findingText,
  missingChanges,
  type ChangedFile,
  type ChecklistCheck,
  type DeliveryChange,
  type DeliveryEvidence,
} from "@sigo/bots/contract";
import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "../../ui/index.ts";

/** What Sigo captured of a result and what the Bot found in it, all as plain text. */
export function BotDeliveryEvidence({
  botName,
  evidence: { changes, checks },
  change,
}: {
  readonly botName: string;
  readonly evidence: DeliveryEvidence;
  readonly change: (path: string) => UseQueryOptions<DeliveryChange>;
}) {
  return (
    <>
      {checks.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-label text-fg-subtle">What {botName} checked</span>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {checks.map((check, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- a checklist can repeat an item, and its order is fixed
              <CheckRow key={index} check={check} />
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <p className="m-0 text-label text-fg-subtle">{changesText(changes)}</p>
        {changes.kind === "captured" && (
          <>
            {changes.files.map((file) => (
              <FileRow key={file.path} file={file} change={change(file.path)} />
            ))}
            {missingChanges(changes).map((line) => (
              <p key={line} className="m-0 text-label wrap-anywhere text-fg-muted">
                {line}
              </p>
            ))}
          </>
        )}
      </div>
    </>
  );
}

function CheckRow({ check }: { readonly check: ChecklistCheck }) {
  const basis = basisText(check);
  return (
    <li className="flex flex-col wrap-anywhere">
      <span>
        <span className="font-semibold">{findingText(check)}</span> {check.item}
      </span>
      {check.note && <span className="text-label text-fg-muted">{check.note}</span>}
      {basis && <span className="text-label text-fg-muted">{basis}</span>}
    </li>
  );
}

/** One changed file. Its lines are read when it is opened. */
function FileRow({
  file,
  change,
}: {
  readonly file: ChangedFile;
  readonly change: UseQueryOptions<DeliveryChange>;
}) {
  const [open, setOpen] = useState(false);
  const { data, isError, refetch } = useQuery({ ...change, enabled: open });
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-label wrap-anywhere">{fileText(file)}</summary>
      {isError ? (
        <p role="alert" className="m-0 flex items-center gap-2 text-label text-fg-muted">
          Could not read this change.
          <Button type="button" size="small" variant="secondary" onClick={() => void refetch()}>
            Try again
          </Button>
        </p>
      ) : (
        <pre className="m-0 max-h-80 overflow-auto font-mono text-label">
          {data ? changeText(data) : "Reading..."}
        </pre>
      )}
    </details>
  );
}
