export type TestColorScheme = "light" | "dark";

export interface OpenOptions {
  readonly width?: number;
  readonly height?: number;
  readonly colorScheme?: TestColorScheme;
  readonly reducedMotion?: boolean;
  readonly storage?: Record<string, string>;
}

export interface TestAppWindow {
  screenshot(path?: string): Promise<Uint8Array>;
  pressClose(): Promise<void>;
}

export interface TestApp {
  shows(text: string): boolean;
  texts(): string[];
  press(selector: string): Promise<void>;
  waitFor(text: string): Promise<void>;
  window(id: string): TestAppWindow;
  screenshot(path?: string): Promise<Uint8Array>;
  setViewport(width: number, height: number): Promise<void>;
  setColorScheme(scheme: TestColorScheme): Promise<void>;
}

export function open(entry: string, options?: OpenOptions): Promise<TestApp>;
export function test(name: string, fn: () => void | Promise<void>): void;
export function expect<T>(actual: T): {
  toBe(expected: T): void;
  toContain(expected: unknown): void;
};
