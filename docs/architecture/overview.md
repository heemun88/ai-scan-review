# Architecture

The local stack runs two TypeScript processes and Redis. Fastify serves the UI, validates GitHub URLs and submits review jobs. A BullMQ worker handles the asynchronous work.

```mermaid
flowchart LR
    B[Local browser] <-->|REST and SSE| A[Fastify API]
    A <-->|BullMQ| R[(Redis with AOF)]
    W[Worker] <-->|Jobs and reviews| R
    W -->|Commit and archive| G[Public GitHub]
    W -->|Optional explanations| O[OpenAI]
```

## From submission to review

1. The API returns a scan ID and a Location header. Concurrent submissions for a canonical repository reuse the active ID.
2. The worker pins a public commit SHA for retries. Each attempt downloads that revision to a private temporary directory and validates the gzip stream against size limits. A failed download blocks simulation.
3. [Mock reports](../../src/modules/scanners/mock.ts) supply fixed Semgrep and Trivy examples tagged with the attempt, repository and commit. The UI discloses the simulation throughout the journey. The worker removes the temporary archive as soon as the mock reports finish or simulation aborts.
4. The processor validates both envelopes, normalizes severity, deduplicates findings and groups compatible fixes. Severity comes first, then the number of findings addressed. Optional AI adds explanations. The deterministic review survives provider failure.
5. Redis holds the result under the job ID. REST and SSE both read the current snapshot. Only the API has a published loopback port.

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING: claimed
    RUNNING --> RETRYING: transient failure with budget
    RETRYING --> RUNNING: delay elapsed and reclaimed
    RUNNING --> QUEUED: recoverable stall
    RUNNING --> FAILED: permanent failure or exhausted budget
    RUNNING --> COMPLETED: synthetic review
    COMPLETED --> [*]: retention removal
    FAILED --> [*]: retention removal
```

Clients may miss intermediate states. Queue events trigger reads, and a five-second reconciliation interval covers lost updates. Heartbeat comments run every fifteen seconds. Terminal states close the stream. After removal the same URL returns an unavailable view and the API returns 404. Submitting again after a terminal state creates a new ID. Legacy download receipts can still return the terminal state `DOWNLOADED`. New jobs follow the diagram above.

## Decisions

1. [Modular monolith](../decisions/001-modular-monolith.md)
2. [BullMQ and Redis](../decisions/002-bullmq-and-redis.md)
3. [Separate API and worker](../decisions/003-separate-api-and-worker.md)
4. [REST and SSE](../decisions/004-sse-over-polling.md)
5. [Deterministic review with optional AI](../decisions/005-deterministic-review-with-ai-enrichment.md)
6. [Job-level retries](../decisions/006-job-level-retries.md)
