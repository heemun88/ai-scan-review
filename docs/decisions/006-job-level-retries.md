# ADR 006 — Retry the complete job

Accepted for local evaluation · 16 December 2026

## Context and decision

Both reports must describe one revision and attempt. Retry transient failures under the original ID and pinned SHA, requesting a fresh pair. Use two ordinary retries by default with exponential delay, jitter and retry hints. Await cancellation before retrying timed-out work. Permanent errors stop immediately. AI fallback completes in the same attempt.

## Alternatives and consequences

Step checkpoints would retain intermediate data and require invalidation rules across attempts. Immediate failure would force resubmission on short outages. Whole-job retries repeat work but avoid mixing evidence. BullMQ permits one stall recovery separately, so a process loss can increase attempt starts. Worker-token checks protect progress and revision writes. External work can still run more than once.

## Reconsideration

Consider checkpoints if repeated work dominates runtime or costs. First define identity, cleanup and expiry for every retained intermediate result.
