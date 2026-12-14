export type PrewarmIntent = "recent" | "pointer" | "focus" | "notification";
type Priority = PrewarmIntent | "current";

const MAX_EXTRA = 4;
const priority: Record<Priority, number> = {
  recent: 0,
  pointer: 1,
  focus: 1,
  notification: 2,
  current: 3,
};

interface Demand {
  readonly environment: string;
  readonly weight: number;
  readonly order: number;
}

/** One demand per owner, with a single budget for the union of all owners and intent sources. */
export class ChannelPrewarm {
  readonly #demands = new Map<string, Demand>();
  readonly #running = new Map<string, () => void>();
  readonly #open: (environment: string) => () => void;
  #order = 0;

  constructor(open: (environment: string) => () => void) {
    this.#open = open;
  }

  set(owner: string, environment: string, intent: Priority): void {
    this.#demands.set(owner, { environment, weight: priority[intent], order: ++this.#order });
    this.#reconcile();
  }

  delete(owner: string): void {
    if (this.#demands.delete(owner)) this.#reconcile();
  }

  #reconcile(): void {
    const ordered = [...this.#demands.values()].sort(
      (a, b) => b.weight - a.weight || b.order - a.order,
    );
    const current = new Set(
      ordered
        .filter(({ weight }) => weight === priority.current)
        .map(({ environment }) => environment),
    );
    const extras = [...new Set(ordered.map(({ environment }) => environment))]
      .filter((environment) => !current.has(environment))
      .slice(0, MAX_EXTRA);
    for (const [environment, close] of this.#running) {
      if (extras.includes(environment)) continue;
      this.#running.delete(environment);
      close();
    }
    for (const environment of extras)
      if (!this.#running.has(environment)) this.#running.set(environment, this.#open(environment));
  }
}
