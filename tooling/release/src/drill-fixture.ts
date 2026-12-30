export function drillFixture(profile: string, now = Date.now()) {
  const digest = "d".repeat(64);
  function incident() {
    const client = { read: now - 4000, write: now - 3000, reconnect: now - 2000, receipt: digest };
    return {
      point: now - 910000,
      damage: now - 10000,
      detected: now - 7000,
      reported: now - 6500,
      approved: now - 6100,
      frozen: now - 6000,
      built: now - 5500,
      switched: now - 5000,
      opened: now - 4500,
      restored: now - 910000,
      id: crypto.randomUUID(),
      pointDigest: digest,
      operator: crypto.randomUUID(),
      approver: crypto.randomUUID(),
      approvalReceipt: digest,
      integrityReceipt: digest,
      denialReceipt: digest,
      unauthorized: 0,
      replayed: 0,
      unexplained: 0,
      web: client,
      desktop: client,
      cli: client,
      control: {
        start: now - 910000,
        end: now - 1000,
        writes: 100,
        observed: 100,
        maxGapMs: 10000,
        receipt: digest,
      },
    };
  }
  const write = incident();
  return {
    schema: 1,
    environment: "isolated-staging",
    candidate: "2".repeat(40),
    profile,
    run: crypto.randomUUID(),
    completed: now,
    deleted: now - 1900,
    purged: now - 1000,
    purgeReceipt: digest,
    barrierMs: 999,
    captureP99Ms: 249,
    protectedGapMs: 900000,
    limits: { rows: 1000, rooms: 12, bytes: 200000 },
    seed: 42,
    scale: { rows: 1000, rooms: 12, bytes: 200000 },
    format: 1,
    cleanupReceipt: digest,
    incidents:
      profile === "small"
        ? { write }
        : {
            write,
            migration: incident(),
            empty: incident(),
            d1: incident(),
            file: incident(),
            revocation: incident(),
            cursor: incident(),
            offline: incident(),
            undo: { ...incident(), undoReceipt: digest },
          },
  };
}
