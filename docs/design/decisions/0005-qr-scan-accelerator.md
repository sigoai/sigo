---
id: 0005
title: QR scan is only an accelerator
group: Connection and account
date: 2026-11
---

# 0005 QR scanning is only an accelerator

Superseded by [0161](./0161-add-phone.md), which applies the Computer's New-device approval setting to QR enrollment.

## Context

Phone login and device trust need a shortest path.

## Decision

QR scanning is only an accelerator: the desktop "Add phone" QR code, when scanned, completes both login and device trust at once.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
