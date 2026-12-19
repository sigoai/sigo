export interface TestApp {
  shows(text: string): boolean;
  texts(): string[];
  press(selector: string): Promise<void>;
  waitFor(text: string): Promise<void>;
}

export function open(entry: string): Promise<TestApp>;
export function test(name: string, fn: () => void | Promise<void>): void;
export function expect<T>(actual: T): {
  toBe(expected: T): void;
  toContain(expected: unknown): void;
};
