---
id: 0268
title: "A device that waits stands in the middle of the computer, and Devices is a page of Settings"
group: Main window (decided 2027-01-01)
date: 2027-01-01
---

# 0268 A device that waits stands in the middle of the computer, and Devices is a page of Settings

> 2027-01-01, decided by the owner after connecting an iPhone and an iPad. Boards: [`DeskDeviceRequest`](../DeskDeviceRequest.dc.html) (new), [`DeskShell`](../DeskShell.dc.html), [`DeskSettingsNav`](../DeskSettingsNav.dc.html), [`DeskDevices`](../DeskDevices.dc.html), [`DeskAddPhone`](../DeskAddPhone.dc.html), [`DeskAccount`](../DeskAccount.dc.html), [`IOSStateEmpty`](../IOSStateEmpty.dc.html), [`IOSPair`](../IOSPair.dc.html), [`IOSStateApproval`](../IOSStateApproval.dc.html).

> Amended by [0272](./0272-the-browser-has-the-desktop-window.md) (2027-01-01): the browser has the same foot, without `Add phone…` in the menu. The dialog opens there too, and names the computer.

## Background

- **Nobody saw where to approve.** The phone showed a code and the word Approve. The computer showed a red dot of 6px on a gear.
- **Devices was a page inside Account.** Whoever wanted to add a phone had to press their own name first.
- **The foot of the sidebar had two icons** ([0239](./0239-the-footer-has-tasks-and-settings.md)). The way to a phone and the way to sign out had no place outside Settings.
- **The first page of the phone said too much**: two sentences, three wide buttons and a way to scan that looked like the least of them.

## Decision

### The computer

- **A device that waits opens one dialog in the middle of the main window**: 480px, a phone joined to a computer, `iPhone wants to connect`, the code at 40/48, and `Deny` and `Approve` side by side, 40px high. Under them the three steps: `Signed in`, `Approve here`, `Connected`.
- **Nothing that is typed answers it.** It can appear while the person writes in a terminal, so no button has the focus and Return does nothing. Only a click on a button, or the keyboard after moving to one by Tab, answers.
- **After Approve the dialog stays** and says `iPhone is connected`, with `Done`.
- **Close and Esc put it aside.** The device still waits in Settings under Devices, and the gear keeps its red dot. The same request does not open the dialog a second time.
- **While `Add phone` is open, that page shows the request**, and no dialog opens. This is also so for a phone that signed in by itself and did not scan the code.
- **While Sigo is not in front, macOS says it too.** A press on the notification opens the window with the dialog.
- **One Approve stays, also after a scan.** The code on the screen of a computer can be photographed, so the owner still says yes ([ADR-0092](../../adr/0092-one-enrollment-policy-for-new-devices.md), [ADR-0098](../../adr/0098-web-workbench-through-the-relay.md)).

### Settings and the foot of the sidebar

- **Devices is a page of its own in the menu of Settings**, after Keyboard. It has the red dot while a device waits. `iPhone just connected. Was that you?` moved there from Account.
- **`Add phone` makes its code when it opens.** macOS still asks once before a code that signs in is made ([ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md)). After `Cancel` there, `Show QR code` asks again.
- **The foot of the sidebar starts with the person**: a letter and the name. It opens a menu with `Add phone…`, `Account` and `Sign out`. Tasks and Settings stand at the right.
- **Signed out, `Sign in` stands in the place of the name**, and there is no Tasks.

### The phone

- **The first page is one line and one button**: `Your agents, anywhere`, then `Scan to connect` filled, `or sign in` with the marks of Apple, GitHub and Google, and `Self-hosted` as a quiet line. Scanning signs in and adds the computer in one step, so it comes first.
- **The page to scan says how to get the code**: `In Sigo there, click your name at the bottom left, then Add phone.`
- **The page that waits shows the computer with the dialog on it**, the code, and `Press Approve on MacBook Pro`. After a minute it says where else the request is. A computer without a window names its command there, and not before.

## Rationale

A person who adds a phone looks from one screen to the other. The two screens now show the same picture, the same code and the same word, so nobody has to know what Devices or a request is.

## Rejected alternatives

- **A notice at the bottom center** (rule M8). It was drawn first. The owner asked for something larger, in the middle, with the steps.
- **Approving by itself after a scan.** It saves one press and lets a photo of the screen in.
- **A page with a list of four steps on the phone.** The person has one thing to do at a time.

## Not covered

- Nothing. The browser was left open here and is settled by [0272](./0272-the-browser-has-the-desktop-window.md).

## Superseded old decisions

- [0239](./0239-the-footer-has-tasks-and-settings.md): no avatar, no name and no menu, and Tasks at the left. The red dots stay as decided there.
- [0167](./0167-settings-window-on-s2.md): Devices as a page inside Account.
- [0243](./0243-the-phones-side-menu-and-several-accounts.md): the order and the words of the first page.

## Corresponding check rules

- Rules [M4](../rules/main-window.md), [D9](../rules/dialogs.md) and [D13](../rules/dialogs.md), [T8](../rules/phone.md) and [T10](../rules/phone.md), checked by eye.
