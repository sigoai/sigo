---
id: 0004
title: "Data channel: end-to-end encrypted relay, direct when reachable"
group: Connection and account
date: 2026-11
---

# 0004 Data channel: end-to-end encrypted relay, direct connection when possible

## Context

Terminal data has to cross the network, and the relay should not see plaintext.

## Decision

The Host daemon connects outbound to the relay with end-to-end encryption; the relay forwards only ciphertext. When a direct connection can be established, it is upgraded automatically, transparently to the user.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
