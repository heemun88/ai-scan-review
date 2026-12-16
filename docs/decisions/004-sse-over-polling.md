# ADR 004 — REST snapshots and server-sent events

Accepted for local evaluation · 16 December 2026

## Context and decision

A browser submits once and follows a single job. Keep GET as the recovery path. Send full snapshots over SSE, subscribing before the initial read. Share queue notifications and coalesce concurrent reads per ID. Periodic reads reconcile missed notifications.

## Alternatives and consequences

Frequent browser polling spends requests on idle jobs. WebSockets add bidirectional session handling to a one-way feed. SSE keeps a connection open, needs proxy support for unbuffered responses and can repeat frames. Clients replace state, close on terminal results and recheck REST on disruption. There is no event replay guarantee.

## Reconsideration

Revisit polling if hosting limits long-lived connections. Consider a bidirectional protocol if interactive controls need continuous low-latency communication.
