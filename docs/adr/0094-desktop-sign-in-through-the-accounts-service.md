---
status: accepted
---

# Desktop sign-in completes through the Accounts Service

Desktop opens the system browser for OAuth. The Accounts Service owns the short-lived Desktop sign-in request and its browser approval. The initiating Desktop retrieves its Account session over HTTPS. Desktop confirms completion after writing the session to Keychain, and the browser reports Desktop sign-in as complete after the Service records that confirmation.

The same handoff applies to the official Service and self-hosted Services. Desktop sign-in no longer depends on an app URL scheme or a local browser callback listener. The browser and Desktop hold independent Account sessions. Access continues to own device trust and enrollment.

## Rationale

The existing browser callback depends on the operating system's default protocol handler. The browser can report success while the installed Desktop never receives the callback. A loopback callback would remove the protocol association but would still depend on a live local listener. A Service-owned request adds expiring Service state and a client read path. It gives Desktop a stable place to resume the handoff after an interruption and gives the browser an authoritative completion result. This prioritizes recovery and truthful UI (P1) while assigning authority and protocol boundaries explicitly (P2, P4).

## Completion and recovery

- The Accounts Service is authoritative for the request outcome. Browser approval makes the session eligible for retrieval. The Service activates the Desktop Account session and records completion together when it accepts Desktop's confirmation that the session is stored in Keychain. Before completion, the pending session cannot authorize product requests and the request can still be canceled or expire (P2, P4).
- A retry by the verified initiator after a lost retrieval response returns the same pending session. A retry after a lost completion response returns the committed result. The account store must enforce a single issuance and a single terminal outcome even when retry, cancellation, and completion compete. Verify this against D1, including response loss after a committed write (P4, P5).
- Desktop owns its active attempt and can recover it after a restart within the request lifetime. Desktop durably invalidates a canceled or superseded attempt before switching Services or starting a replacement. A late result cannot replace the active local Account session. If the Service had already committed completion, end that Account session through sign-out (P1, P2, P4).
- The browser can be closed after the Service records approval. Before approval, Desktop can reopen the current request. After approval, the browser shows progress until the Service records completion or a terminal failure. A self-hosted Service without a configured Web origin serves the browser sign-in and status pages on its own origin using the same request contract. A configured Web site can establish its own independent Account session (P1, P3, P4).

## Contract rollout

- Version the sign-in contract. Preserve existing valid Account sessions. Apply the upgrade requirement to new sign-ins through retired Desktop and interactive CLI clients (P4, P1).
- For the official Service, verify the signed Desktop package, update feed, and compatible CLI are available before demanding the new contract. Coordinate the Service and Web promotion with those releases. Keep an upgrade response at the retired browser entry so old clients can show how to recover. Remove the retired exchange once interactive CLI sign-in has moved off it (P4, P1).
- For self-hosted Services, report which side needs an update when the client and Service sign-in contracts differ. Use the same versioned contract and retain the same account-session semantics (P4, P1).

## Release evidence

Verify the complete flow from native Settings with a signed macOS package and the real Chrome and Safari browsers. Cover official and self-hosted Services, including self-hosting without a configured Web origin. On a Mac where the old scheme still resolves to Electron, verify that browser approval completes through the Service handoff. Exercise network loss, restart, Keychain failure, and late results. Measure from Service approval to the usable native Account interface. The initial healthy-network target is p95 at or below two seconds. Use the first baseline to set the release threshold (P5, P1).

## Related decisions

- [ADR-0087: Native Desktop workbench on NSH](0087-native-desktop-workbench-on-nsh.md)
- [Design decision 0080: Desktop sign-in entry](../design/decisions/0080-no-welcome-sign-in-in-settings.md)
- [Design decision 0104: Desktop sign-in browser flow](../design/decisions/0104-desktop-sign-in-browser-flow-and-connected-page.md)
