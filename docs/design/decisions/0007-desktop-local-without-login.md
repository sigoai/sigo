---
id: 0007
title: Desktop can view the local computer without login; cross-device always goes through the account
group: Connection and account
date: 2026-11
---

# 0007 Desktop can observe the local machine without login; cross-device always goes through the account

## Context

Desktop observes the local core through the local Host daemon (local owner identity, [ADR-0014](../../adr/0014-one-environment-service-per-computer.md)), without depending on a network service; cross-device access requires an account.

## Decision

Desktop can observe local terminals without logging in; cross-device access always goes through account plus relay, with no more invite codes or LAN pairing UI.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

Superseded: invite codes and the LAN pairing UI.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
