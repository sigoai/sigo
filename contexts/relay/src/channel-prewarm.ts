export type PrewarmIntent = "recent" | "pointer" | "focus" | "notification";
type Priority = PrewarmIntent | "standing" | "current";

const MAX_EXTRA = 4;
/** Standing demands that open at once, and the pause before the next ones. */
const STANDING_BATCH = 4;
const STANDING_PAUSE_MS = 500;
const priority: Record<Priority, number> = {
  recent: 0,
  pointer: 1,
  focus: 1,
  notification: 2,
  standing: 3,
  current: 4,
};

interface Demand {
  readonly environment: string;
  readonly weight: number;
  readonly order: number;
}

/**
 * One demand per owner, with a single budget for the union of all owners and intent sources.
 * A `standing` demand follows an Environment that must stay connected, such as one in an account-wide
 * Inbox. It takes no seat of that budget, and new ones open a few at a time.
 */
export class ChannelPrewarm {
  readonly #demands = new Map<string, Demand>();
  readonly #running = new Map<string, () => void>();
  readonly #open: (environment: string) => () => void;
  /** Environments that have been wanted before: leaving `current` must not wait behind new ones. */
  readonly #admitted = new Set<string>();
  #pause: ReturnType<typeof setTimeout> | undefined;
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
    const wanted = (weight: number) =>
      new Set(
        ordered.filter((demand) => demand.weight === weight).map(({ environment }) => environment),
      );
    const current = wanted(priority.current);
    const standing = [...wanted(priority.standing)].filter(
      (environment) => !current.has(environment),
    );
    this.#admit(current, standing);
    const extras = [...new Set(ordered.map(({ environment }) => environment))]
      .filter((environment) => !current.has(environment) && !standing.includes(environment))
      .slice(0, MAX_EXTRA)
      .concat(standing.filter((environment) => this.#admitted.has(environment)));
    for (const [environment, close] of this.#running) {
      if (extras.includes(environment)) continue;
      this.#running.delete(environment);
      close();
    }
    for (const environment of extras)
      if (!this.#running.has(environment)) this.#running.set(environment, this.#open(environment));
  }

  /** Lets standing Environments in, a batch at a time. */
  #admit(current: ReadonlySet<string>, standing: readonly string[]): void {
    for (const environment of this.#admitted)
      if (!current.has(environment) && !standing.includes(environment))
        this.#admitted.delete(environment);
    for (const environment of current) this.#admitted.add(environment);
    // The order of the demands is newest first; the ones that waited longest go first.
    const waiting = standing.filter((environment) => !this.#admitted.has(environment)).toReversed();
    if (waiting.length === 0 || this.#pause !== undefined) return;
    for (const environment of waiting.slice(0, STANDING_BATCH)) this.#admitted.add(environment);
    this.#pause = setTimeout(() => {
      this.#pause = undefined;
      this.#reconcile();
    }, STANDING_PAUSE_MS);
  }
}
