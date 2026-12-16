# AI Scan Review Experience

> Historical scope. The assignment allows mocked scans. See the [current acceptance checks](../../acceptance.md) for the implemented Start Scan journey.


**Design specification · 16 December 2026 · Product flow confirmed · Implementation pending**

## 1. Product and scope

A developer enters a public GitHub repository URL, starts a review, watches it progress and returns to a shareable report. The first screen of the report answers three questions. What deserves attention first? Why does it matter? Which action addresses it? Every conclusion links back to findings.

The assignment allows a mocked scan and estimates three hours. The owner chose a larger scope with real Semgrep and Trivy results, restart recovery, optional OpenAI assistance and CI. Track actual development time in the README. This document describes intended behavior. It makes no claim that these capabilities already exist.

### Required end-to-end experience

The user's only required actions are entering the URL of their own public GitHub repository and selecting **Start Scan**. The application takes responsibility for the rest of the workflow.

1. **Preparing.** The application obtains a temporary local copy of the authorized repository at the selected default-branch commit.
2. **Scanning.** Semgrep and Trivy each produce a fresh report for this attempt. After completion, another submission starts a fresh scan even if the commit has stayed the same.
3. **Analyzing findings.** The application validates both reports, normalizes their findings, removes duplicates and groups recommendations. A missing required report prevents publication.
4. **Generating review.** The deterministic review is sufficient for publication. Optional OpenAI explanations add context. The user sees the result at the original scan URL.

| Data | Lifetime | Visibility |
|---|---|---|
| Local repository copy | Temporary, scoped to one attempt | Worker only |
| Raw Semgrep and Trivy reports | Temporary, scoped to one attempt | Worker only |
| Final review and job state | Redis under the age and count policy in §5 | Sanitized API response and UI |

**Report storage (A).** Redis retains the completed review with normalized findings, grouped actions, summary, analysis mode and metadata. The same URL remains readable until retention removes the job. Temporary cleanup never deletes the published review.

**Temporary cleanup (B).** Each attempt owns separate temporary data. After work stops, clean up on success, failure, timeout or graceful shutdown, including before a retry. At worker startup, reclaim abandoned attempts from the worker’s own storage before accepting new work. Skip active or uncertain ownership. Record cleanup failures without exposing contents and retry reclamation at the next startup. No periodic sweeper in the MVP.

Never persist source files or raw reports in Redis, logs or AI requests. Users need no prepared reports, uploads or manual scanner commands.

**Acceptance boundary.** Fresh scans are required for product acceptance. This specification records their expected behavior. The implementation mechanics of repository acquisition and scanner execution remain outside the accompanying plan. Fixtures are test-only and cannot satisfy end-to-end acceptance.

## 2. User journey

Use English copy, a light neutral background, indigo accents, readable typography, monospaced identifiers and text labels alongside severity colors. Serve responsive HTML, CSS and vanilla JavaScript from Fastify. All actions work with a keyboard. Announce stage changes to assistive technology.

1. **Start.** One GitHub URL field, a Start Scan button and a link to API docs. Explain public default-branch scope and that users must have permission to review the project. Show validation errors next to the field.
2. **Progress.** Navigate to `/scans/{id}` on acceptance. Show the repository, attempt count, elapsed time, completed stages out of four and each source's status. Stages are Preparing, Scanning, Analyzing findings and Generating review. Show retry delay and a safe failure reason when applicable. Avoid invented percentages. Closing the tab has no effect on work.
3. **Review.** Show repository, commit, evidence timestamps, review time, data origin and AI mode. Lead with the highest reported severity and counts, then expandable recommended actions, searchable findings with severity and source filters, and review details. Offer New Scan. Explain incomplete metadata, unavailable AI and expired links in plain language.

A successful empty report says “No findings reported by these checks.” It never certifies the repository as safe. A failed review offers an appropriate next step and shows no partial report.

## 3. Runtime and ownership

**Decision · Embedded.** The application owns the environment in which Semgrep and Trivy run. Users need no repository CI setup, external scanning service or report upload.

**Decision · Shared worker container.** The local single-user MVP separates API and worker containers. Jobs share the worker environment without per-job security isolation. See [ADR 003](../../decisions/003-separate-api-and-worker.md) for residual risks and conditions for revisiting this choice.

One npm project uses a supported Node.js LTS release and strict TypeScript. Build two Docker images from one multi-stage Dockerfile. Run separate API and worker processes with Redis as the only shared state service. The browser talks only to the API.

| Location | Responsibility |
|---|---|
| `src/api.ts` | Compose HTTP, queue producer, events and logging dependencies |
| `src/worker.ts` | Compose worker, review dependencies, review engine and optional AI adapter |
| `src/config/` | Read environment once and validate process-specific settings |
| `src/modules/scans/` | Routes, TypeBox contracts, submission, lifecycle, progress and orchestration |
| `src/modules/scanners/` | Report contracts, Semgrep and Trivy schemas, parsers and normalization |
| `src/modules/review/` | Pure finding model, grouping, ordering, counts and recommendations |
| `src/modules/ai/` | Prompt, enrichment policy, output validation and LLMProvider port |
| `src/infrastructure/` | HTTP server, SSE transport, Redis, BullMQ, OpenAI implementations |
| `src/shared/` | Common error and logging primitives only |
| `public/` | Static UI, assets and browser-side state |
| `tests/` | Unit, integration, end-to-end and fixtures |

Modules expose public contracts through `index.ts`. Review depends on no framework. Scanners and AI consume review types. Scans orchestrates their public interfaces and owns ScanQueue and ScanEventSource ports. Infrastructure implements ports. Keep framework types in boundary code. Use manual dependency injection at both entry points. Avoid a DI container, a second database and a separate frontend build.

## 4. Submission and HTTP contract

Accept HTTPS GitHub owner/repository URLs only. Reject credentials, custom ports, query strings, fragments, ambiguous paths, unsupported hosts and branch or commit selectors. Normalize case, trailing slash and optional .git suffix before deduplication. Use the canonical owner/repository pair as the active key. The scan refers to the default-branch revision at first resolution. A branch change after pinning does not invalidate this job. Never use a user-supplied host for outbound requests.

| Endpoint | Contract |
|---|---|
| POST /api/scans | Body contains repositoryUrl. Return 202 after queue acceptance with id, current status, deduplicated flag and Location pointing to the status resource |
| GET /api/scans/{id} | 200 with authoritative snapshot including a completed report or terminal error when applicable |
| GET /api/scans/{id}/events | SSE snapshots while active, final snapshot then close |
| GET /health | Readiness of API and Redis, 503 if unavailable |
| GET /docs and /docs/json | Swagger UI and OpenAPI generated from route schemas |

A scan has an opaque UUID, canonical repository, pinned SHA when known, status, stage, attempt counters, stage progress, timestamps and optional next retry time. Use the serialized refresh strategy below for snapshot ordering. Public fields exclude raw job data, provider responses and stack traces.

Use RFC 9457 application/problem+json for HTTP errors with type, title, status, detail, instance, stable code and requestId. Use 400 for malformed input, 404 for missing or expired IDs, 429 for submission throttling and 503 for unavailable queue services. A failed accepted job remains a 200 resource with a sanitized domain error. Distinguish inaccessible repository, scan failures, mismatched evidence, invalid reports, size limit and exhausted retries.

## 5. Queue, recovery and events

BullMQ stores job data, progress and final return value in Redis. Enable AOF with a persistent Docker volume and no eviction. Document the selected flush policy and possible write loss during host failure. Redis persistence alone provides no disaster recovery guarantee. Restrict Redis to the Compose network.

- Atomically deduplicate submissions through the queue across QUEUED, RUNNING and RETRYING, including delayed retries. Concurrent callers receive the winning job ID. A terminal job releases the active key. No result cache by commit.
- Keep the original commit SHA across retries. Both reports must belong to the same scan, attempt, repository and revision. If either is missing, invalid or mismatched, fail the review. Distinguish valid zero findings from absent coverage. Reject oversized inputs and outputs before storing results.
- Process both required reports under an all-or-nothing policy. Only the successful job return value publishes a report. A worker restart may repeat processing and provider calls. Make final results idempotent by scan ID. Never promise exactly-once execution.
- On transient errors retry the entire job with exponential backoff and jitter, honoring applicable retry delays. Two configured retries allow three ordinary attempts. Permanent input errors fail immediately. A timed-out attempt ends before the next attempt begins.
- Treat loss of a worker lock separately from application failures. Recover stalled jobs through BullMQ with a bounded stall count. Show recovered work under the original ID. A graceful stop stops claiming jobs, drains active work within a deadline and closes connections.
- Keep completed and failed jobs for up to 24 hours by age policy, capped separately at 1,000 and 200 jobs. Age cleanup is lazy. Count limits can shorten availability. Job count alone does not bound memory, so cap serialized report size and monitor Redis capacity.

| State | Allowed outcomes |
|---|---|
| QUEUED | RUNNING |
| RUNNING | COMPLETED, FAILED, RETRYING or QUEUED after stall recovery |
| RETRYING | RUNNING when due |
| COMPLETED, FAILED | Terminal until removal |

Use one QueueEvents subscriber per API instance and a local registry keyed by scan ID. Subscribe before reading the initial snapshot. Treat events as refresh signals. Serialize reads per scan, marking a pending refresh when an event arrives during a read. Send the latest snapshot on connect and reconnect. Periodically reconcile active subscriptions so missed events cannot strand the UI. Heartbeats keep the stream alive. Remove listeners and timers on disconnect. The browser closes EventSource on terminal state and uses REST after stream errors to distinguish expiry from a temporary outage. No sticky sessions or replay log required.

## 6. Deterministic review

A normalized finding carries a stable ID, source, source rule or advisory ID, original severity, normalized severity, title, plain-language description, affected component or location, evidence reference and optional remediation. Retain source provenance and timestamps. Exclude secrets, raw snippets and untrusted markup from the UI, logs and provider input.

1. Map explicit Critical, High, Medium and Low labels directly. Keep informational findings separate. Preserve unmatched labels as Unknown with the original label visible. Document and fixture-test any source-specific translation. Unknown is never silently equivalent to Low.
2. Collapse exact duplicate observations using a canonical representation of all normalized evidence fields including source, rule, component, version, location, original severity and remedy. Derive stable IDs from this representation, independent of input order. Preserve conflicting severities and fixes as separate observations and flag the conflict for manual review. Preserve distinct locations and cross-source evidence. Count unique findings after deduplication.
3. Group only findings with the same affected target and compatible documented remedy. Conflicting observations, different fixed versions or unclear remedies stay separate. Give missing remediation a manual review action with a link to the source details.
4. Assign each action the highest known severity in its group. Sort descending by severity, then descending by unique finding count, then by stable action ID. Display unknown counts separately. No weighted risk score or separate priority scale.
5. Present counts and highest known severity as reported evidence. If all severities are unknown, say so. If no findings remain, return empty actions. A template supplies a readable summary even without AI.

**Acceptance example.** Two High findings sharing one documented update and a third High finding requiring another action produce three findings and two actions. The shared update appears first. A duplicate observation does not increase its count. A single Critical action sorts ahead of both.

## 7. AI assistance

After deterministic analysis, the worker may make one structured OpenAI request per processing attempt through the official SDK. Disable automatic SDK retries. No agent framework, tools or chat history. Configure the model at deployment and select a tested default during implementation. Do not send repository contents, private URLs, secrets, raw evidence or individual identifiers unrelated to the review.

Build an allowlisted, bounded input from normalized facts, action IDs and finding IDs. Treat report text as untrusted data. Ask for an executive summary, risk explanations and action explanations referencing existing IDs. Validate the response schema, lengths and references. Reject invented IDs or any attempted changes to scores, counts, order or prescribed actions. Schema validation cannot establish factual accuracy. Label AI prose and show source evidence beside it.

| Condition | Display |
|---|---|
| Valid response | AI_ENRICHED with provider and model |
| Disabled or no key | DETERMINISTIC with disabled or missing-key reason |
| Timeout, provider error, invalid output or budget exceeded | DETERMINISTIC with safe reason |

Validate and size-check the deterministic result first. Reserve the last five seconds of the attempt for finalization and skip AI if that window has begun. Bound the provider deadline by both the configured timeout and the start of this window. If enrichment exceeds the final byte limit or arrives too late, discard it and publish the prevalidated fallback within the same attempt.

AI failure never retries the entire job or hides a completed deterministic review. Keep credentials worker-only. Inform users when sanitized data may leave the service. In CI use a fake provider and assert the exact data boundary. Verify a live response separately only when a configured key and approved sample are available.

## 8. Configuration and operation

**Licensing.** Maintain [Third-party notices](../../../THIRD_PARTY_NOTICES.md) with exact tool versions and separate rule provenance. Review rights for the intended distribution before sharing a build or deploying to production. Document commercial restrictions in the README.

**Tool versions.** Pin exact Semgrep and Trivy releases in the worker build. Update manually in reviewed changes and verify parser compatibility before merging. Record both actual tool versions in each review and show them in review details. A pinned release and commit alone do not guarantee identical findings when rules or data change. Automated version updates are out of MVP scope.

**Resource policy.** Define infrastructure defaults for worker CPU, memory and temporary storage in `docker-compose.yml`. Allow overrides through `WORKER_CPUS`, `WORKER_MEMORY_LIMIT` and `WORKER_TEMP_STORAGE_LIMIT`. Use a nonempty shell value first, then a nonempty project `.env` value, then the Compose default. These limits apply to the shared container as a whole. Choose numeric defaults during container validation and document any host-specific storage constraints.

Keep application limits (concurrency, deadlines, repository and report sizes) in validated application configuration with local overrides in `.env`. Document both groups separately in `.env.example`. Pass only the required application settings to each process. Infrastructure variables are for Compose interpolation only.

Provide .env.example, ignore .env and validate configuration at startup. Compose defaults support startup without an OpenAI key. Only the config module reads process.env. Proposed defaults follow.

| Setting | Default |
|---|---|
| PORT, LOG_LEVEL | 3000, info |
| REDIS_URL | redis://redis:6379 |
| WORKER_CONCURRENCY | 2 |
| SCAN_MAX_RETRIES, SCAN_BACKOFF_DELAY_MS | 2, 2000 |
| SCAN_TIMEOUT_SECONDS | 300 per attempt |
| MAX_REPOSITORY_SIZE_MB | 100 when repository size metadata is available |
| MAX_REPORT_BYTES | 2 MiB per source and for the final serialized result |
| SCAN_RETENTION_SECONDS | 86400 |
| SCAN_MAX_COMPLETED_JOBS, SCAN_MAX_FAILED_JOBS | 1000, 200 |
| AI_ENABLED, AI_PROVIDER | true, openai |
| OPENAI_API_KEY, AI_MODEL | optional secret, configurable model |
| AI_TIMEOUT_MS | 30000 within the remaining attempt budget |

Bind the API to localhost by default. Opaque links are bearer-like access for anyone who can reach the service. No authentication, tenancy, report history or private repositories. Do not expose this demo publicly without access control. Use non-root containers, health checks and structured Pino logs with request ID, scan ID, duration, attempt and safe error code. Do not log full URLs bearing scan IDs in shared logs.

Run with `docker compose up --build`. Provide make up, down, logs, lint, test and ci. GitHub Actions on push and pull request runs Biome formatting and lint checks, strict type checking, Vitest unit tests, integration and recovery tests with real Redis via Testcontainers, then builds both images. Keep make ci equivalent. No image publishing or deployment.

## 9. Acceptance and verification

| Scenario | Observable pass condition |
|---|---|
| Keyless review | With no OpenAI key the same scan flow produces a deterministic review and actions |
| Fresh scan (outstanding) | For an authorized test project with no pre-existing reports, the URL submission leads to two newly generated reports and a review. Repeating after completion on the same SHA produces a fresh run |
| Wrong source or stale evidence | No unrelated results, no partial success, useful failure |
| Ten concurrent equivalent URLs | One active job and a common ID, a new ID after completion |
| Reload or API restart | Same URL restores the current state and a terminal report remains accessible |
| Worker crash | Kill an isolated worker process after RUNNING and before completion, start a replacement on the same Redis, observe one final report under the same ID without resubmission |
| Pinned evidence | Advance the branch between attempts and verify the retry keeps its original SHA without mixing reports across attempts |
| Conflicting findings | Shuffle observations with conflicting fixes and severities and verify identical counts, stable IDs and separate actions |
| AI budgets | Oversized enrichment and a provider exceeding the reserved deadline each yield a bounded deterministic report in the same attempt |
| Retry policy | Two transient failures then success, exhausted retries, zero retries and permanent errors follow their separate paths |
| One required report fails | No final report after failure, even if the other source succeeded |
| AI behavior | Valid grounded references enrich the report, missing key, invalid IDs and timeout preserve deterministic results without job retry |
| HTTP and SSE | Fastify inject verifies schemas and problem responses. A real streaming connection verifies reconnect, missed-event reconciliation, terminal close and cleanup |
| Limits | Oversized reports fail safely, evicted job returns 404, UI explains expiry |

Unit tests cover URL handling, schema validation, normalization, deterministic ordering, grouping, zero findings, unknown severity and retry classification. Exercise the HTTP workflow with fixtures, recording this as an integration test. Reserve end-to-end acceptance for the fresh scan scenario. Keep live provider calls outside CI. Record separately which real evidence and live integrations were actually verified.

## 10. Delivery documentation

Write an English README with product rationale, quick start, sample walkthrough, endpoints including SSE examples, configuration, testing, trade-offs, actual time spent, limitations, AI data handling and an accurate account of coding-agent usage and human decisions.

In docs/architecture/overview.md include three Mermaid diagrams covering containers, end-to-end sequence and state transitions. Under docs/decisions/ record six ADRs covering the modular monolith, Redis with BullMQ, separate processes, SSE with REST, deterministic review with optional AI and job-level retries. Each records context, alternatives, consequences and conditions for reconsideration.

Defer private repositories, OAuth, durable history, cross-scan analytics, step-level retries, conversational AI and custom scoring. Keep the unresolved execution requirement in section 1 visible in any implementation plan and delivery status.
