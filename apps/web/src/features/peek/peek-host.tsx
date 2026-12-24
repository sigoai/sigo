import { lazy, Suspense, useEffect, useEffectEvent, type ReactNode } from "react";

import { usePeek, type PeekTarget } from "./peek-slot.tsx";

const FilePeek = lazy(() =>
  import("./file-peek.tsx").then(({ FilePeek: component }) => ({ default: component })),
);
const ChangesSheet = lazy(() =>
  import("../files/changes-sheet.tsx").then(({ ChangesSheet: component }) => ({
    default: component,
  })),
);
const TerminalPeek = lazy(() =>
  import("./terminal-peek.tsx").then(({ TerminalPeek: component }) => ({ default: component })),
);

function PeekContent({ target, close }: { target: PeekTarget; close: () => void }) {
  switch (target.kind) {
    case "file":
      return <FilePeek target={target} close={close} />;
    case "changes":
      return <ChangesSheet target={target} close={close} />;
    case "terminal":
      return <TerminalPeek target={target} close={close} />;
  }
}

/** The panes of a Space, with the peek over them. The panes keep their size and take no input meanwhile. */
export function PeekHost({
  place,
  children,
}: {
  /** What the panes show. A peek belongs to it, and closes when another tab or Space comes in front. */
  readonly place: string;
  readonly children: ReactNode;
}) {
  const { target, close } = usePeek();
  const leave = useEffectEvent(close);
  useEffect(() => () => leave(), [place]);
  return (
    <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
      <div inert={target !== undefined} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {children}
      </div>
      {target && (
        <Suspense fallback={null}>
          <PeekContent target={target} close={close} />
        </Suspense>
      )}
    </div>
  );
}
