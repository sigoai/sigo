import { installMemoryLocalStorage, resetRegisteredStores } from "@sigo/state/testing";
import { afterEach } from "vitest";

const storage = installMemoryLocalStorage();

afterEach(() => {
  resetRegisteredStores();
  storage.clear();
});
