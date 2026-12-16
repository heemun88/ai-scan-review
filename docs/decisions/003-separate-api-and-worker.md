# ADR 003 — Separate API and worker, shared worker container

**Accepted for the local, single-user MVP · 16 December 2026**

## Context

The HTTP API should stay responsive if background work fails. We also want a local demo that starts with Docker Compose. Repository contents remain untrusted even when the user owns the repository.

## Decision

Run the API and worker in separate containers. Reuse one long-lived worker container for multiple jobs, including concurrent jobs. Each attempt has its own temporary data, but all attempts share the worker's operating environment. The MVP provides no per-job security boundary.

## Consequences

The API has a separate process lifecycle. A worker restart can interrupt several jobs together. A compromised worker could expose other jobs' files, Redis access and the optional OpenAI key. Separate directories and cleanup reduce accidental data mixing but cannot contain a compromised process. Shared host resources can also affect API availability.

Keep the demo local and single-user. Document this limit in the README before the quick start. Treat repository contents as data. Keep temporary files out of persistent storage and logs. Verify cleanup on completion, failure, timeout and restart. These are design requirements pending implementation.

## Alternatives and reconsideration

A disposable environment per attempt reduces shared state at the cost of more lifecycle management. A microVM adds a separate kernel and more operational overhead. Revisit isolation before accepting work from independent users, exposing the service publicly or handling sensitive repositories. At that point require a separate security boundary for each attempt and review access to secrets and shared services.
