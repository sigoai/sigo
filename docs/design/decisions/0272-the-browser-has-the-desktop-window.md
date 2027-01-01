---
id: 0272
title: "The browser has the window of Desktop, and no home page"
group: Main window (decided 2027-01-01)
date: 2027-01-01
---

# 0272 The browser has the window of Desktop, and no home page

> 2027-01-01, decided by the owner after comparing both clients. Implemented in SIGO-1594. Boards: [DeskShell](../DeskShell.dc.html) (`platform` = `web`, `reach`), [WebFirstUse](../WebFirstUse.dc.html) (new), [DeskDevices](../DeskDevices.dc.html) (`view` = `computer`, `computerOffline`, `waiting`), [DeskDeviceRequest](../DeskDeviceRequest.dc.html) (`platform` = `web`) and [DeskAccount](../DeskAccount.dc.html).

## Background

- **The work is the same, the frame is not.** Spaces, tabs, splits, Files, Changes and Chat are in the browser ([ADR-0098](../../adr/0098-web-workbench-through-the-relay.md)). Its sidebar has `Inbox` and an account row where Desktop has `Agents` and two icons.
- **The first page was a settings page.** `/` showed `My computers`, down to `Delete account`.
- **After a week away the sidebar was empty.** It listed only computers that had answered in the last seven days.
- **The quota did not add up.** It counts every computer and the list hid the development ones, so `3 / 3` could stand over two rows.

## Decision

### Scope

- **The whole signed-in interface is the one of Desktop**: sidebar, tab bar with `Files` and `Changes` at its end, context menus, selecting several agents, empty states, notices, and the groups and order of Settings. [0270](./0270-helpers-show-below-their-agent.md) and [0271](./0271-the-agent-that-changed-last-is-first.md) are part of it. Tasks, Projects, Documents and Bot conversations are the same pages already.
- **One board, `DeskShell`, rules both clients**, with `platform` = `web` for the differences. `DeskDevices` shows the computer list in Settings. `WebFirstUse` shows the steps before a computer opens.
- **Not in the browser**: window controls, the menu bar, updates of the app, native menus (the same entries stand in menus of the page), and keys that the browser keeps for itself.
- **A narrow window keeps one pane**, with the sidebar over the page (rule [M15](../rules/main-window.md)).

### The way in

- **There is no home page.** After sign-in the first of these that holds opens:
  1. the last location;
  2. a Space on the trusted computer that was online most recently;
  3. the Tasks of a Workspace, for people who have no computer, such as colleagues who came in with Lark;
  4. the first-use page.
- **`My computers` is gone.** Computers, quota and account deletion are in Settings. `Show in My computers` leaves the menus of Desktop. `/computers/<id>` stays for the CLI and notifications. Settings opens Devices directly from the computer links that need it.
- **First use keeps the shell and the sidebar and has one next step.** The sidebar offers neither `New Bot` nor the `+` of Spaces, because there is no computer for them:
  - No computer is linked: `Get Sigo for Mac`, with the command for a server in small text below.
  - No computer has approved this browser: the list of computers. Choosing one sends the request, and the code and where to approve it show in place. Once approved, a Space opens by itself.
- **Trusted computers that are all offline are not first use.** What was there last opens, marked `Offline`.
- **A request is sent only when a person chooses a computer**, never by itself.

### Sidebar

- **Same structure, order, words and empty states**: Bots, Spaces, Agents, and at the foot the person, Tasks and Settings as in [0268](./0268-a-device-that-waits-stands-in-the-middle.md). The menu of the person has `Account` and `Sign out`. `Add phone…` is not in it, because a computer makes that code.
- **Intentional difference: the filter starts at all computers**, because a browser sits at none of them. The choice is kept for this account and Service. Every computer has its real name, and none is `This computer`.
- **Every linked computer is listed in Devices.** Release builds keep development computers there unless opened explicitly. The sidebar lists the other computers and the ones opened explicitly. The one in use is open, also while it is offline; every other one is folded and shows who waits. What a person opens or folds still wins, and the only listed computer stays open ([0212](./0212-the-sidebar-lists-one-computer.md)). This holds for both clients. On Desktop the Space in front stays open while its computer is offline. `Agents` lists the agents of every connected computer.
- **Every computer for which this browser holds a device key is tried quietly in the background.** This never causes a request. One that has not approved the browser says `Not approved`. Cloud computers cost while they are connected, so they connect only when opened.
- **An offline computer stays listed** with its last known content, which can be read and not operated.
- **`Agents` takes the place of `Inbox`.** Agents, operations to approve and Local Tasks that wait are in `Needs you`. A mention or a request in a Workspace is the red dot on Tasks. A device that waits for approval is the red dot on Settings, which then opens Devices.
- **A device that waits also opens the dialog of [0268](./0268-a-device-that-waits-stands-in-the-middle.md) in the middle of the browser window**, with all its rules: nothing that is typed answers it, Close puts it aside, the same request does not open it twice, and the red dot stays. It names the computer that is asked. Only a browser that this computer already trusts gets it, and an answer on one client closes it on the others.
- **The word on screen is `Agents`.** `Inbox` stays the name of the data, and the phone does not change.

### Settings

- **Structure as on Desktop, without `General`.** Devices is a page of its own in the menu, after Keyboard. Account holds Sign-in methods, Plan and Personal access tokens, with `Delete account…` behind `⋯`.
- **Devices lists the computers and the quota.** Development ones are a group of their own, so the number adds up.
- **Each computer has its own page.** A trusted browser can see the phones and browsers with access, decide pending requests, revoke other devices, change the approval policy and sign out. An offline computer can be removed from the account. Devices of several computers are never on one list, because access belongs to one computer.
- **Restoring a revoked device requires local owner access (P4).** On the computer, use `sigo device list` and `sigo device restore`. The browser can only see trusted devices and pending requests.
- **Space icons follow separately.** The browser assigns a mark to each Space. The computer will own that choice under [ADR-0134](../../adr/0134-the-computer-owns-the-space-icon.md) (SIGO-1605).

## Rationale

P1 decides: a person who knows one client knows the other, and the first thing they see is their work. P3 gives one board and one set of rules in place of two. The dialog is P1: 0268 exists because nobody saw the red dot, and a server without a screen is approved most easily in a browser. The computer in use stays open when it goes offline, because what the person was reading must not close by itself (P1). For requests P4 stands over P1: asking by itself would save a click, and teach people to approve what they did not start.

## Rejected alternatives

- **A home page with the computers.** It is one more place, and everything on it is in the sidebar or in Settings.
- **The filter starts at the computer used last.** An agent that waits on another one would be a dot before it is a row.
- **Ask every computer for approval after sign-in.** Each of them would show a dialog that nobody asked for.
- **A foot without the person, and Devices inside Account.** Both were planned before 0268 changed them on Desktop. Keeping them would give each client its own foot and its own Settings (P3).
- **Only the red dot for a device that waits in a browser.** That is what nobody saw on Desktop.
- **`Delete account` as the last row of Account.** It is rare, and the two clients would differ for no reason.
- **Every offline computer folded.** The Space a person is in would leave the list at the moment its computer does.
- **One list of the devices of all computers.** Revoking a phone there would not say which computer it can no longer reach.

## Superseded old decisions

- [0212](./0212-the-sidebar-lists-one-computer.md), [0239](./0239-the-footer-has-tasks-and-settings.md) and [0254](./0254-the-sidebar-shows-only-what-is-there.md): what each left open for the browser under `Not covered`. For both clients, how an offline computer is listed in 0212.
- [0268](./0268-a-device-that-waits-stands-in-the-middle.md): the account row of the browser and its notice for a waiting device.
- [0103](./0103-remove-offline-computers.md): `Remove` on a row of `My computers`. In the browser it is on the page of the computer.

## Corresponding check rules

- Rules [M3, M4, M11 and M15](../rules/main-window.md) and [D9, D13](../rules/dialogs.md), checked by eye.
