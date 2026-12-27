---
id: 0012
title: Implicit take-control
group: Reply and take-control
date: 2026-11
---

# 0012 Implicit take control

## Context

When multiple devices observe the same terminal, it has to be decided whose input and whose size take effect.

## Decision

Implicit take control: there is no "Take control" button, no read-only mode, and no "confirm before taking control" toggle. Whichever device a key press, paste or send comes from, the input is delivered from that device, and the PTY is reflowed to that device's visible area. Opening, focusing, scrolling and rotating do not count as input and do not change the PTY size. (Web and desktop have been revised by ADR-0016: when the window gains focus or a pane is attached, control is taken at this device's size. The phone follows since [0207](./0207-the-phone-fits-the-terminal-it-opens.md).)

Devices that are not typing keep watching the live picture as usual; when their size differs from this device, the picture is scaled or letterboxed to this device's visible area, without changing the PTY. Only when another device has just typed does the pane title bar show "<device name> just typed" in a secondary color, without a confirmation popup.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

Superseded: the "Take control" button, read-only mode, and the "confirm before taking control" toggle (landed in SIGO-116).

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
