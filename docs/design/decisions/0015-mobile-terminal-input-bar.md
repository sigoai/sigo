---
id: 0015
title: Input bar at the bottom of the mobile terminal page
group: Reply and take-control
date: 2026-11
---

# 0015 Input bar at the bottom of the phone terminal page

## Context

The phone terminal page must achieve input-means-take-control while not permanently showing status tags.

> Superseded by [0060](./0060-mobile-inbox-density-and-terminal-input.md) (2026-12-04): the terminal view types straight into the terminal; the bottom is one row of key bar, keyboard toggle and Compose. The Chat view keeps its input box.

## Decision

The bottom of the phone terminal page is always an input bar; tapping the keyboard button expands the key bar, and pressing a key delivers it. The top does not show "Read-only" or "You are operating"; it only shows "<device name> just typed · uses the other side's size" when another device has just typed.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
