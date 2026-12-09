import { afterEach, expect, test } from "vitest";

import {
  FILE_PEEK_DEFAULT_WIDTH,
  FILE_PEEK_MIN_WIDTH,
  FILE_PEEK_WIDTH_STORAGE_KEY,
  readStoredPeekWidth,
  writeStoredPeekWidth,
} from "./file-peek-state.ts";

afterEach(() => {
  localStorage.clear();
});

test("clamps remembered width to valid range and rejects corrupt localStorage values", () => {
  expect(readStoredPeekWidth()).toBe(FILE_PEEK_DEFAULT_WIDTH);

  writeStoredPeekWidth(680);
  expect(readStoredPeekWidth()).toBe(680);

  writeStoredPeekWidth(100);
  expect(readStoredPeekWidth()).toBe(FILE_PEEK_MIN_WIDTH);

  localStorage.setItem(FILE_PEEK_WIDTH_STORAGE_KEY, "not-a-number");
  window.dispatchEvent(new StorageEvent("storage", { key: FILE_PEEK_WIDTH_STORAGE_KEY }));
  expect(readStoredPeekWidth()).toBe(FILE_PEEK_DEFAULT_WIDTH);
});
