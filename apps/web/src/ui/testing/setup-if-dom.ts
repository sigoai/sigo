// Pure logic tests opt into Node. Component tests still get the full jsdom setup.
if (typeof document !== "undefined") {
  await import("./setup.ts");
}
