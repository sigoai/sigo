# Client Capabilities

What each Sigo client must do under [ADR-0098](./adr/0098-web-workbench-through-the-relay.md). Core capabilities are required on all three clients. The rest may differ, and this list records the reason.

Status comes from reading the code on 2026-12-23 (Web terminals and Inbox: 2026-12-24; Web files and changes: 2026-12-25), not from running the apps. `Present` means an implementation exists.

## Core

| Capability                                 | Web     | Mobile  | Desktop |
| ------------------------------------------ | ------- | ------- | ------- |
| Inbox: see and answer what needs you       | Present | Present | Present |
| View a live terminal                       | Present | Present | Present |
| Take control and type, including CJK input | Present | Present | Present |
| Chat: read a conversation and reply        | Missing | Present | Present |
| Review code changes                        | Present | Present | Present |
| Recover from network loss, sleep, restart  | Present | Present | Present |

## Allowed differences

| Capability                       | Web                | Mobile            | Desktop       | Reason                                                |
| -------------------------------- | ------------------ | ----------------- | ------------- | ----------------------------------------------------- |
| Spaces, tabs, and splits editing | Yes, wide window   | No split editing  | Yes           | A phone shows one terminal at a time.                 |
| Files rail and file Peek         | Yes                | Not required      | Yes           | These are large-screen tools.                         |
| Scratch, terminal Peek           | Planned            | Not required      | Yes           | These are large-screen tools.                         |
| Local use without an account     | No                 | No                | Yes           | Only Desktop runs beside the local Host daemon.       |
| Push notifications               | Not planned        | Yes               | Local notices | Mobile owns push delivery.                            |
| Shortcuts such as Command-W      | Browser keeps them | Hardware keyboard | Yes           | A page cannot safely claim keys the browser reserves. |
