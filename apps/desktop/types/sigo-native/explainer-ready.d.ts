import type { Accessor } from "nsh";

/** The card of an Explainer that the terminal on a pane just published. */
export interface ExplainerReadyCardVm {
  readonly paneId: string;
  readonly explainerId: string;
  readonly title: string;
  /** `data:` URL of the picture, or empty while there is none. */
  readonly thumbnail: string;
  /** The line with the cursor, in points from the top of the pane. */
  readonly cursorTop: number;
  readonly cursorBottom: number;
}

export interface ExplainerReadySnapshot {
  readonly cards: readonly ExplainerReadyCardVm[];
}

export interface SigoExplainerReadyModule {
  snapshot(): Promise<Accessor<ExplainerReadySnapshot>>;
  /** Opens the Explainer in the Peek and takes the card away. */
  open(paneId: string): void;
  dismiss(paneId: string): void;
}
