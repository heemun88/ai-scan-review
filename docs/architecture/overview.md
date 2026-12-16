# Architecture

The [local stack](../../README.md) runs one TypeScript codebase in two processes. The API owns HTTP and browser assets. The worker consumes download jobs from BullMQ and contacts public GitHub. The preview runs separately in memory.

## Containers

```mermaid
flowchart LR
    B[Local browser] <-->|REST and SSE| A[Fastify API]
    A <-->|BullMQ| R[(Redis with AOF)]
    W[Worker] <-->|Jobs and receipts| R
    W -->|Commit and archive| G[Public GitHub]
```

Redis is internal to Compose. Only the API has a published loopback port. The worker uses unauthenticated GitHub requests. Redis holds job state and receipt metadata. Archive bytes stay in worker temporary storage. The worker removes temporary files during normal cleanup. Reclaiming abandoned files after worker loss remains open.

## Submission to download

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant Q as BullMQ and Redis
    participant W as Worker
    participant G as GitHub
    B->>A: POST repository URL
    A->>Q: Submit by canonical repository key
    Q-->>A: New or active ID
    A-->>B: 202 with Location
    B->>A: Read snapshot and subscribe if active
    Q->>W: Claim job
    opt No pinned commit
        W->>G: Resolve default branch
        W->>Q: Persist SHA under job lock
    end
    W->>G: Request archive for pinned SHA
    G-->>W: Compressed archive
    W->>W: Check size and gzip integrity, remove archive
    W-->>Q: Return compressed byte count
    Q-->>A: State change
    A->>Q: Read canonical snapshot
    A-->>B: DOWNLOADED and close stream
    B->>A: GET same ID on reload
    A-->>B: Retained snapshot or 404
```

The diagram shows a successful download. The API sets `mode` to `download` on snapshots for these jobs. Retries reuse the pinned SHA. The worker limits compressed and expanded bytes without extracting files. Neither scanner runs. A successful receipt contains `commitSha` and `archiveBytes` and has no review.

## Review with injected reports

The preview and integration tests use synthetic inputs. The API never accepts report uploads. The scans module orchestrates the attempt. The scanners module parses two report formats. The review module preserves conflicts and orders actions by highest severity, then coverage, then stable ID. A missing, invalid or mismatched pair prevents publication. The AI module can attach explanations to known IDs. It cannot change the underlying facts.

## Public state

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING: claimed
    RUNNING --> RETRYING: transient failure with budget
    RETRYING --> RUNNING: delay elapsed and reclaimed
    RUNNING --> QUEUED: recoverable stall
    RUNNING --> FAILED: permanent failure or exhausted budget
    RUNNING --> DOWNLOADED: archive verified and removed
    DOWNLOADED --> [*]: retention removal
    RUNNING --> COMPLETED: synthetic review
    COMPLETED --> [*]: retention removal
    FAILED --> [*]: retention removal
```

Clients may miss intermediate states. Queue events trigger reads, and a five-second reconciliation interval covers lost updates. Heartbeat comments run every fifteen seconds. Terminal states close the stream. After removal the same URL returns an unavailable view and the API returns 404. Submitting again after a terminal state creates a different ID in the queue tests.

## Decisions

1. [Modular monolith](../decisions/001-modular-monolith.md)
2. [BullMQ and Redis](../decisions/002-bullmq-and-redis.md)
3. [Separate API and worker](../decisions/003-separate-api-and-worker.md)
4. [REST and SSE](../decisions/004-sse-over-polling.md)
5. [Deterministic review with optional AI](../decisions/005-deterministic-review-with-ai-enrichment.md)
6. [Job-level retries](../decisions/006-job-level-retries.md)
