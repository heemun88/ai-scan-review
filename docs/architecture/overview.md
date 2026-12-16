# Architecture

The [local stack](../../README.md) runs one TypeScript codebase in two processes. The API owns HTTP and browser assets. The worker entry point currently checks Redis and claims no jobs. The dashed paths below require an input adapter. The preview runs separately in memory.

## Containers

```mermaid
flowchart LR
    B[Local browser] <-->|REST and SSE| A[Fastify API]
    A <-->|BullMQ| R[(Redis with AOF)]
    W[Worker] -->|Health check| R
    W -.->|Jobs and results| R
    W -.->|Pending| I[Fresh scan input]
    W -.->|Optional facts| O[OpenAI]
```

Redis is internal to Compose. Only the API has a published loopback port. The worker alone receives provider credentials. Job state and normalized results belong in Redis. Source and raw reports must stay in the worker's temporary storage. The attempt storage helper requires an explicit set of stopped owners. Production detection of stopped sessions and integration with real temporary data remain open.

## Submission to review

The first branch describes Compose today. The second follows the integration tests, with synthetic inputs and a fake or absent provider. The API never accepts report uploads.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant Q as BullMQ and Redis
    participant W as Processor
    participant I as ScanInput
    B->>A: POST repository URL
    alt No input adapter
        A-->>B: 503 SCAN_UNAVAILABLE
    else Input available
        A->>Q: Submit by canonical repository key
        Q-->>A: New or active ID
        A-->>B: 202 with Location
        B->>A: Subscribe to events for ID
        A->>Q: Read snapshot after subscribing
        A-->>B: Current snapshot
        Q->>W: Claim job
        W->>I: Resolve revision if unpinned
        W->>Q: Persist SHA and stage updates
        W->>I: Request pair for this attempt
        I-->>W: Reports and metadata
        W->>W: Validate pair and rank actions
        opt Provider and time available
            W->>W: Validate optional prose or fall back
        end
        W-->>Q: Return complete review
        Q-->>A: State change
        A->>Q: Read canonical snapshot
        A-->>B: Terminal SSE frame and close
        B->>A: GET same ID on reload
        A->>Q: Read retained result
        A-->>B: Snapshot or 404
    end
```

The scans module orchestrates the attempt. The scanners module parses two report formats. The review module preserves conflicts and orders actions by highest severity, then coverage, then stable ID. A missing, invalid or mismatched pair prevents publication. The AI module can attach explanations to known IDs. It cannot change the underlying facts.

## Public state

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING: claimed
    RUNNING --> RETRYING: transient failure with budget
    RETRYING --> RUNNING: delay elapsed and reclaimed
    RUNNING --> QUEUED: recoverable stall
    RUNNING --> FAILED: permanent failure or exhausted budget
    RUNNING --> COMPLETED: bounded result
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
