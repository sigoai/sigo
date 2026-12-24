import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { ChevronsDown, ChevronsUp, SquareTerminal, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Kbd,
} from "../../../ui/index.ts";
import { m, transitions } from "../../../ui/motion/index.ts";
import { useShortcut, useShortcutHint } from "../../keyboard/shortcuts.ts";
import { iconButtonClass } from "../../shell/sidebar/sidebar-row.ts";
import { usePanesInFront } from "../panes-context.ts";
import { TerminalScreen, useTerminalSession } from "../terminal-screen.tsx";
import { TerminalStatus } from "../terminal-status.tsx";
import { useStageSize } from "../use-stage-size.ts";
import { ScratchGrip } from "./scratch-grip.tsx";
import { saveScratchHeight, scratchHeightStore, sheetHeight } from "./scratch-height.ts";
import { useKeyboardIn } from "./use-keyboard-in.ts";
import type { ScratchControl } from "./use-scratch.ts";

const slide = {
  hidden: { opacity: 0, y: "10%" },
  shown: { opacity: 1, y: 0, transition: transitions.enter },
};

/** The shell. Hidden with the sheet, it stays connected and gives up control. */
function ScratchTerminal({
  reference,
  frame,
  open,
  takes,
  held,
  header,
  onEnded,
}: {
  reference: TerminalReference;
  frame: RefObject<HTMLElement | null>;
  open: boolean;
  takes: boolean;
  held: boolean;
  header: (status: ReactNode) => ReactNode;
  onEnded: (reference: TerminalReference) => void;
}) {
  const [fresh] = useState(open && takes);
  const session = useTerminalSession(reference, fresh);
  const ended = useStore(
    session.store,
    ({ link }) => link.kind === "stopped" && link.problem === "ended",
  );
  const tell = useEffectEvent(() => onEnded(reference));
  useEffect(() => {
    if (ended) tell();
  }, [ended]);
  const mounted = useRef(false);
  const takeAgain = useEffectEvent(() => {
    if (!takes) return;
    session.take();
    session.focus();
  });
  useEffect(() => {
    // The first time, a fresh terminal takes the keyboard itself.
    if (open && mounted.current) takeAgain();
    mounted.current = true;
  }, [open]);
  return (
    <>
      {header(<TerminalStatus session={session} />)}
      <TerminalScreen
        session={session}
        frame={frame}
        shown={open}
        focused={false}
        fresh={fresh}
        held={held}
      />
    </>
  );
}

/**
 * The Scratch terminal over the lower part of the panes, which keep their size (ScratchTerminal
 * board). It is never in the layout.
 */
export function ScratchSheet({ control }: { control: ScratchControl }) {
  const { scratch, hide, sheet } = control;
  const { open, zoomed, session, phase, takes } = useStore(scratch.store, (state) => state);
  const { openAsPane } = usePanesInFront();
  const { ref, size } = useStageSize();
  const saved = useStore(scratchHeightStore, (height) => height);
  const [preview, setPreview] = useState<number>();
  const [placing, setPlacing] = useState(false);
  const hideKey = useShortcutHint("toggle-scratch");
  const paneKey = useShortcutHint("open-scratch-as-pane");
  const hasKeyboard = useKeyboardIn(sheet);
  const ready = open && session !== undefined && phase === "ready" && !placing;

  function place() {
    if (!session || !ready) return;
    setPlacing(true);
    void openAsPane(session.reference.terminalId)
      .then((placed) => placed && scratch.placed())
      .finally(() => setPlacing(false));
  }
  useShortcut("open-scratch-as-pane", place, {
    available: ready,
    // Elsewhere its key belongs to Chat and to the programs in the panes.
    availableNow: () => ready && hasKeyboard(),
    unavailableReason: "Requires the keyboard in an open Scratch",
  });
  useShortcut("toggle-pane-zoom", scratch.toggleZoom, { available: open, viewport: sheet });
  useEffect(() => {
    // Without a shell in it yet, the sheet itself has the keyboard, so that Escape closes it.
    if (open && !session && takes) sheet.current?.focus({ preventScroll: true });
  }, [open, session, takes, sheet]);

  const panes = size?.height ?? 0;
  const height = sheetHeight(preview ?? saved, panes);
  const sizeLabel = zoomed ? "Make smaller" : "Make larger";
  const SizeIcon = zoomed ? ChevronsDown : ChevronsUp;
  const header = (status?: ReactNode) => (
    <header className="flex h-11 flex-none items-center gap-2 pr-2 pl-3.5">
      <SquareTerminal aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
      <h2 className="m-0 flex-none text-body font-semibold">Scratch terminal</h2>
      <span className="min-w-0 truncate text-body text-fg-subtle" title={session?.root}>
        {session?.name}
      </span>
      {status}
      <div className="ms-auto flex flex-none items-center gap-1">
        <Button type="button" variant="ghost" size="small" disabled={!ready} onClick={place}>
          Open as pane
          {paneKey && (
            <Kbd variant="plain" aria-hidden="true">
              {paneKey}
            </Kbd>
          )}
        </Button>
        <button
          type="button"
          aria-label={sizeLabel}
          title={sizeLabel}
          onClick={scratch.toggleZoom}
          className={iconButtonClass}
        >
          <SizeIcon aria-hidden="true" className="size-4" />
        </button>
        <button
          type="button"
          aria-label="Hide"
          title={["Hide", hideKey].filter(Boolean).join(" ")}
          onClick={hide}
          className={iconButtonClass}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
    </header>
  );

  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 z-2 flex flex-col justify-end">
      {(open || session) && (
        <m.section
          ref={sheet}
          variants={slide}
          initial="hidden"
          animate={open ? "shown" : "hidden"}
          role="dialog"
          aria-modal="false"
          aria-label={session ? `Scratch terminal of ${session.name}` : "Scratch terminal"}
          data-slot="scratch-sheet"
          tabIndex={-1}
          hidden={!open}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || session || event.defaultPrevented) return;
            event.preventDefault();
            hide();
          }}
          className="ring-hairline pointer-events-auto relative flex flex-col overflow-hidden rounded-card bg-surface-pane text-fg shadow-overlay ring-line-overlay outline-none [&[hidden]]:hidden"
          style={{ height: zoomed ? "100%" : height }}
        >
          {!zoomed && (
            <ScratchGrip
              height={height}
              panes={panes}
              onPreview={setPreview}
              onDone={(next) => {
                setPreview(undefined);
                if (next !== undefined) saveScratchHeight(next);
              }}
            />
          )}
          {session ? (
            <ScratchTerminal
              key={JSON.stringify(session.reference)}
              reference={session.reference}
              frame={sheet}
              open={open}
              takes={takes}
              held={preview !== undefined}
              header={header}
              onEnded={scratch.ended}
            />
          ) : (
            <>
              {header(
                phase === "opening" && (
                  <span role="status" className="flex-none text-label text-fg-muted">
                    Opening…
                  </span>
                ),
              )}
              {phase === "failed" && (
                <Empty role="alert">
                  <EmptyHeader>
                    <EmptyTitle>Scratch did not open</EmptyTitle>
                    <EmptyDescription>
                      The computer did not start a shell for this folder.
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button type="button" variant="primary" onClick={scratch.retry}>
                      Try again
                    </Button>
                  </EmptyContent>
                </Empty>
              )}
            </>
          )}
        </m.section>
      )}
    </div>
  );
}
