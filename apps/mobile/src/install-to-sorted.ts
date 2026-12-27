// The Hermes of React Native 0.88 has `toReversed`, `toSpliced` and `with`, and lacks `toSorted`. The contexts use it, so
// a signed-in app does not start without this.
type Compare = (a: unknown, b: unknown) => number;

if (typeof Array.prototype.toSorted !== "function") {
  // oxlint-disable-next-line eslint/no-extend-native -- a standard method that the engine lacks
  Object.defineProperty(Array.prototype, "toSorted", {
    configurable: true,
    writable: true,
    value(this: readonly unknown[], compare?: Compare): unknown[] {
      return Array.from(this).sort(compare);
    },
  });
}
