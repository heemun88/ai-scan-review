# ADR 002 — BullMQ and Redis

Accepted for local evaluation · 16 December 2026

## Context and decision

Reloads and API restarts must preserve job identity. Use BullMQ for atomic active-job deduplication, delayed retries and stalled-job handling. Redis holds progress and the final result on the same job. A named volume and append-only log with one-second fsync support restarts.

## Alternatives and consequences

An in-process queue loses state at exit. A database-backed queue would require implementing or adopting its own lease and retry protocol. Redis adds a dependency and memory limits matter. Recent writes can be lost on a crash. Lazy age and count trimming makes link lifetime variable. A full store can reject writes under the no-eviction policy.

## Reconsideration

Add a durable result store when history, audit retention, analytics or strict recovery objectives become requirements. Revisit queue capacity when memory pressure affects submissions.
