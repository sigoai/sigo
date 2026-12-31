export function plannedShardIds(webCount = "1") {
  if (!/^[1-4]$/.test(webCount)) {
    throw new Error("Web unit shard count must be between 1 and 4");
  }
  return {
    "test-web": Array.from({ length: Number(webCount) }, (_, index) => index + 1),
    "test-server": [1, 2, 3],
    "rust-test": [1, 2, 3, 4],
    e2e: [1, 2, 3, 4, 5],
    "e2e-real-core": [1, 2, 3, 4, 5, 6, 7],
  };
}

export function plannedMatrices(webCount) {
  return { ...plannedShardIds(webCount), "mobile-bundle": ["ios", "android"] };
}
