# AI Scan Review Implementation Plan

> Historical scope. The assignment allows mocked scans. See the [current acceptance checks](../../acceptance.md) for the implemented Start Scan journey.


> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the owner of a public GitHub repository a progress view and a traceable review of fresh findings from one URL submission.

**Architecture:** A Fastify process and a separate worker share BullMQ and Redis. The review module owns deterministic facts and the optional OpenAI adapter supplies explanations. The UI follows authoritative snapshots over REST and SSE.

**Tech Stack:** Node.js LTS, strict TypeScript, npm, TypeBox, Fastify, Pino, BullMQ, Redis, OpenAI SDK, vanilla JS, Vitest, Testcontainers, Docker Compose, Biome and GitHub Actions.

---

[Design specification](../specs/2026-12-16-ai-scan-review-design.md) · 16 December 2026 · [Acceptance evidence](../../acceptance.md) · Gates A and B open

> **Later change.** The download-only flow supersedes the idle worker and pre-enqueue 503 behavior recorded below. See the [current contract](../../../README.md#http-and-live-updates). Both fresh-scan gates remain open.

Checked steps record delivered outcomes, including equivalent commit subjects and checks covered by the full suite. Early failing-test runs without retained evidence remain unchecked. Task 12 has an idle worker and no real-input shutdown or tool versions. Task 14 has a dependency inventory with distribution review outstanding. Gate B requires real evidence.

## Delivery boundary and order

The fresh scan in §1 is a required product outcome. This plan covers the surrounding application and processing of results. Repository retrieval and scanner execution have no implementation steps here. Track them as an open dependency at Gate A. Until that dependency is satisfied, production must return an explicit unavailable response. Never connect fixture data to a production URL. No upload screen or pre-existing report catalog is part of the design.

Work from the repository root in order. Tasks 1–5 deliver a testable review library. Tasks 6–10 deliver queue and HTTP contracts. Tasks 11–14 cover the browser, runtime and verification. Gate B determines whether the product can ship. Each task is one commit. Repeat the red/green cycle per named case using @test-driven-development. Stage only the listed paths plus any module barrel exporting a new public contract. Use @verification-before-completion before claiming a milestone.

## File ownership

| Paths | Responsibility |
|---|---|
| `src/config`, `src/shared` | Typed environment and safe diagnostic fields |
| `src/modules/review`, `src/modules/scanners` | Stable evidence model, pure review functions and format readers |
| `src/modules/ai`, `src/infrastructure/openai` | Enrichment policy and provider transport |
| `src/modules/scans`, `src/infrastructure/queue` | Application contracts, lifecycle and storage adapters |
| `src/infrastructure/http`, `src/api.ts`, `src/worker.ts` | HTTP boundary and process composition |
| `public`, `tests`, `docs` | Browser, independent checks and delivery evidence |

### Task 1. Bootstrap and configuration

- [x] Create `package.json`, `package-lock.json`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `.gitignore` and `.env.example`. Pin an LTS major and lock compatible dependencies. Define scripts for build, typecheck, lint and test using tsc, biome check and vitest run. Exclude .env, dist, coverage and node_modules.
- [x] Write `tests/unit/config.test.ts` against `parseConfig(env, role)`. Assert missing key is valid, zero retries is valid, negative retries and zero concurrency fail and the API object never contains the secret.
- [ ] Run `npm test -- tests/unit/config.test.ts`. Expect a missing config module.
- [x] Create `src/config/config.ts` and `src/config/config.schema.ts`. Validate §8 defaults, integer bounds, URL and log level. Parse booleans explicitly. Only this module accesses process.env. Document the selected model default and package versions.
- [x] Run `npm ci && npm run typecheck && npm test -- tests/unit/config.test.ts`. Expect exit 0.
- [x] Commit as `chore: establish strict build and process configuration`.

### Task 2. Evidence and identity

- [x] In `tests/unit/finding.test.ts`, assert exact duplicates collapse, different locations survive and unknown source labels retain their original text.
- [ ] Run `npm test -- tests/unit/finding.test.ts`. Expect missing finding exports.
- [x] Create `src/modules/review/finding.ts`, `severity.ts` and `index.ts` in the same folder. Encode an ordered tuple of normalized evidence fields from §6, excluding timestamps and input position. Hash its serialized form for stable IDs. Keep unknown severity distinct from informational.
- [x] Check that swapping the order of conflicting fixes or severities leaves the same two IDs and a conflict marker. Run `npm test -- tests/unit/finding.test.ts` expecting all cases green.
- [x] Commit as `feat: preserve stable evidence identities and conflicts`.

### Task 3. Report readers

- [x] Create synthetic `tests/fixtures/semgrep.json` and `tests/fixtures/trivy.json` with innocuous example labels and no code or credentials. In `tests/unit/reports.test.ts` cover valid empty results, malformed data, oversized input and a mismatched scan, attempt or SHA.
- [ ] Run `npm test -- tests/unit/reports.test.ts`. Expect missing readers.
- [x] Create `src/modules/scanners/index.ts`, `report-pair.ts`, `semgrep.parser.ts` and `trivy.parser.ts` in that module. Check byte limits before parsing, validate source-specific schemas and compare the application envelope to the expected identity. Return only normalized fields. Fail closed on missing coverage.
- [x] Run `npm test -- tests/unit/reports.test.ts`. Expect empty arrays only for valid empty coverage. Separately record whether sanitized real report examples were available for parser compatibility testing.
- [x] Commit as `feat: validate and normalize paired report data`.

### Task 4. Deterministic actions

- [x] Create `tests/unit/review.test.ts` with the §6 example plus zero findings, only unknowns, absent remedy and conflicts. Assert the ordered action sizes for the three High observations.

```ts
expect(review.actions.map(action => action.findingIds.length)).toEqual([2, 1])
expect(review.findings).toHaveLength(3)
expect(review.actions.flatMap(action => action.findingIds).sort())
  .toEqual(review.findings.map(finding => finding.id).sort())
```

- [ ] Run `npm test -- tests/unit/review.test.ts`. Expect missing review function.
- [x] Create `src/modules/review/review.engine.ts`, `grouping.ts` and `prioritization.ts`. Deduplicate before counting. Group only exact compatible remedies on the same target. Keep conflicts separate for manual review. Sort by highest severity, group size and stable ID. Produce counts, linked evidence and a deterministic summary.
- [x] Run `npm test -- tests/unit/review.test.ts`. Also reverse the input and compare the complete output including finding order. Expect deep equality.
- [x] Commit as `feat: explain and order actions using source evidence`.

### Task 5. Optional AI enrichment

- [x] Create `tests/unit/ai.test.ts` with a recording fake, a fake clock and sentinel strings for forbidden fields. Cover disabled, no key, invalid IDs, timeout, malformed output, oversized response and one successful request.
- [ ] Run `npm test -- tests/unit/ai.test.ts`. Expect missing enrichment module.
- [x] Create `src/modules/ai/index.ts`, `llm-provider.ts`, `enrich.ts` and `src/infrastructure/openai/provider.ts`. Allowlist bounded facts and IDs. Validate structured summary and explanations. Merge only prose linked to known IDs. Use one SDK call with retries disabled and a cancellation deadline.
- [x] Compute `Math.min(aiTimeoutMs, deadlineMs - nowMs - 5000)`. Skip nonpositive budgets. Prevalidate the full serialized deterministic result for every bounded reason code. On failure preserve facts and set the specific fallback reason. Test a valid late response and a valid explanation that makes the combined report exceed the byte cap. Both must produce a bounded deterministic result in the same attempt.
- [x] Run `npm test -- tests/unit/ai.test.ts`. Expect zero calls when skipped, one otherwise, no forbidden fields, no altered counts and no thrown provider errors.
- [x] Commit as `feat: bound optional explanations and preserve deterministic results`.

## Gate A. Required integration dependency

**Selected model · Embedded.** Scanning belongs to application-managed infrastructure. The local MVP uses one shared worker container under [ADR 003](../../decisions/003-separate-api-and-worker.md). Jobs have no separate security boundary. Only the final review is retained in Redis under §5. Clean temporary data after each attempt and reclaim abandoned data at startup. The licensing policy is recorded in [Third-party notices](../../../THIRD_PARTY_NOTICES.md). Release-specific clearance remains pending. The execution dependency remains open.

- [x] Record the availability of the real fresh-scan capability separately from parser compatibility. Until available, report `SCAN_UNAVAILABLE` as HTTP 503 on production submission before enqueueing. Keep existing status reads accessible. Tests may inject an isolated data double.
- [x] In `tests/integration/cleanup.test.ts` use disposable test directories for concurrent attempts. Verify cleanup after completion, failure, timeout, retry and graceful shutdown. Simulate restart with abandoned, active and unknown-owner directories. Only abandoned data may be removed at startup. Confirm the retained review is still readable by ID after cleanup. Run `npm test -- tests/integration/cleanup.test.ts` and expect all cases to pass.
- [ ] Keep §1 lifetime checks open for real source and raw report cleanup after success, timeout, failure and worker loss. Unit tests for synthetic data cannot close this gate. Tasks below can proceed independently using test-only dependencies.

### Task 6. Submission and snapshots

- [x] Create `tests/unit/submission.test.ts`. Check equivalent GitHub URLs, credentialed URLs, encoded separators, branch paths, fragments, unsupported hosts and invalid UUIDs.
- [ ] Run `npm test -- tests/unit/submission.test.ts`. Expect missing submission contracts.
- [x] Create `src/modules/scans/index.ts`, `repository-url.ts`, `snapshot.ts`, `scan-queue.ts` and `scan-event-source.ts`. Normalize accepted owner/repository keys. Model the five §5 states as a discriminated union. Expose result only on COMPLETED and a safe domain error only on FAILED.
- [x] Run `npm test -- tests/unit/submission.test.ts && npm run typecheck`. Expect one canonical key for all accepted variants and no raw payload in snapshots.
- [x] Commit as `feat: define submission and public lifecycle contracts`.

### Task 7. Redis-backed queue

- [x] Create `tests/integration/redis.ts` for isolated Redis Testcontainers and `tests/integration/queue.test.ts`. Hold a synthetic job active during ten concurrent submissions. Include delayed retry, post-completion resubmission, expiry and count limits.
- [ ] Run `npm test -- tests/integration/queue.test.ts` with Docker available. Expect missing adapter. Treat Docker startup failure as an environment issue.
- [x] Create `src/infrastructure/queue/connection.ts`, `queue.ts` and `snapshot.ts`. Use atomic active-key deduplication with fresh candidate UUIDs. Return the winning ID and compare with the candidate to set deduplicated. Keep completed results on their original job. Map retained state and errors explicitly.
- [x] Run `npm test -- tests/integration/queue.test.ts`. Expect one winning ID, nine duplicates and a new ID after terminal state. Trigger later completions to observe lazy removal.
- [x] Commit as `feat: deduplicate active jobs and bound Redis retention`.

### Task 8. Attempt lifecycle and recovery

- [x] Create `tests/integration/retries.test.ts`, `tests/integration/recovery.test.ts` and `tests/fixtures/worker-process.ts`. Use a synthetic task barrier and separate child processes. Assert permanent failure, two transient failures then success, exhaustion, timeout and zero retries.
- [ ] Run `npm test -- tests/integration/retries.test.ts tests/integration/recovery.test.ts`. Expect missing worker lifecycle.
- [x] Create `src/modules/scans/lifecycle.ts` and `src/infrastructure/queue/worker.ts`. Publish stage snapshots and retry timing. Set ordinary attempts to `1 + SCAN_MAX_RETRIES`, use exponential delay with jitter, honor retry hints and bound stalled recovery independently. On timeout cancel the active work and await its termination before allowing another attempt. Hold cancellation open behind a test barrier and assert no retry starts until release. Prevent late attempts from publishing. Ensure a missing required result never yields partial success.
- [x] Create `src/modules/scans/scan.processor.ts` to compose paired report validation, deterministic review, optional enrichment and publication through the job return value. Inject synthetic report pairs only at the input boundary in tests. Check a mismatched pair produces neither an AI request nor a published review.
- [x] In the recovery test wait for RUNNING and the barrier, kill only the test child with SIGKILL and start a replacement against the same Redis. Use bounded event waits and clean up children and containers even after assertion failure.
- [x] Rerun both test files. Expect one final result at the original ID, the original revision despite a simulated branch change, no cross-attempt evidence and no duplicate submission.
- [x] Commit as `feat: recover interrupted jobs and bound ordinary retries`.

### Task 9. HTTP and OpenAPI

- [x] Create `tests/integration/http.test.ts` with Fastify inject. Check all §4 routes except streaming, 202 Location, terminal failure as 200, 400, 404, 429 and 503. Check unavailable production capability never enqueues.
- [ ] Run `npm test -- tests/integration/http.test.ts`. Expect missing app factory.
- [x] Create `src/infrastructure/http/app.ts`, `problem.ts`, `src/modules/scans/routes.ts` and `schema.ts`. Register Swagger before routes. Reuse TypeBox for request and response schemas. Provide readiness, submission throttling and RFC 9457 errors with correlation IDs. Suppress stack traces and secrets.
- [x] Run `npm test -- tests/integration/http.test.ts`. Verify generated paths, content types and readiness during Redis failure.
- [x] Commit as `feat: expose typed HTTP resources and problem details`.

### Task 10. SSE and reconciliation

- [x] Create `tests/integration/events.test.ts` using an ephemeral loopback port and streaming client. Simulate an update during the first read, dropped event, reconnect, unrelated job and client close.
- [ ] Run `npm test -- tests/integration/events.test.ts`. Expect missing stream route.
- [x] Create `src/infrastructure/queue/events.ts` and `src/infrastructure/http/sse.ts`. Register in app.ts. Share one QueueEvents subscription per process. Register each client before the first read, serialize per-ID refreshes and coalesce concurrent signals. Reconcile periodically and send heartbeat comments.
- [x] Repeat the test. Expect a current initial snapshot, eventual terminal snapshot even after a lost event, closure and zero remaining per-client timers and listeners.
- [x] Commit as `feat: reconcile scan snapshots over SSE`.

### Task 11. Browser experience

- [x] Create `tests/integration/ui.test.ts` using a DOM test environment with fake fetch and EventSource. Cover submission, deep-link reload, retry countdown, expiry, failure, empty results and linked evidence.
- [ ] Run `npm test -- tests/integration/ui.test.ts`. Expect missing browser module.
- [x] Create `public/index.html`, `public/styles.css`, `public/app.js` and `public/review.js`. Serve both browser routes from app.ts. Implement §2 in English. Use textContent for untrusted strings, keyboard controls, status announcements and an AI disclosure. Filter findings without changing global counts.
- [x] On stream failure resync through REST. Close on terminal state or 404. Run `npm test -- tests/integration/ui.test.ts` and verify injected markup renders as text. Check narrow and desktop layouts in a test-only harness.
- [x] Commit as `feat: present progress and actionable reviews at stable URLs`.

### Task 12. Process composition and containers

- [x] Create `tests/integration/processes.test.ts` for startup without credentials, readiness, unavailable integration, graceful shutdown and redacted logs.
- [ ] Run `npm test -- tests/integration/processes.test.ts`. Expect missing entry points.
- [ ] Create `src/api.ts`, `src/worker.ts` and `src/shared/logging.ts`. Wire role-specific dependencies. Keep secrets worker-only. Stop new work on shutdown, drain within a deadline and close events, HTTP and Redis handles.
- [ ] Document exact Semgrep and Trivy version pins and the manual upgrade procedure in the README. For each change, rerun `npm test -- tests/unit/reports.test.ts` against compatible fixtures and verify both versions survive in the API and review details. At Gate B compare reported versions to actual versions for the accepted run.
- [x] Create `Dockerfile`, `.dockerignore` and `docker-compose.yml`. Use a shared build and two non-root targets, localhost API binding, private Redis, AOF every second, persistent volume, no eviction and health checks. Exclude secrets, tests and fixture assets from runtime images.
- [x] Set worker CPU, memory and temporary storage defaults in Compose per §8. Document the three optional overrides separately from application settings in `.env.example`. With a disposable configuration, verify defaults, project file overrides and shell precedence for each limit. Inspect only the relevant resource fields. Verify effective container limits under concurrent load and record any unsupported storage limits. Check application settings remain unchanged.
- [x] Run `npm run build && npm test -- tests/integration/processes.test.ts && docker compose config --quiet && docker compose up --build --wait`. Check `curl --fail http://localhost:3000/health` and `curl --fail http://localhost:3000/docs/json`. Expect 200 when API and Redis are ready. Verify Gate A independently. Run `docker compose down` without removing volumes.
- [x] Commit as `build: separate API and worker runtime images`.

### Task 13. Reproducible verification

- [x] Create `tests/integration/journey.test.ts`. Exercise POST, active deduplication, streaming, API restart, GET and final action links through the real worker lifecycle and scan.processor.ts with isolated synthetic inputs. Assert the fixture-derived group counts and AI fallback reasons in the final HTTP response. Verify keyless and fake-provider branches.
- [x] Run `npm test -- tests/integration/journey.test.ts`. Confirm the assertions detect a missing stage or unlinked action by temporarily breaking the test double, then restore it.
- [x] Create `Makefile` and `.github/workflows/ci.yml`. Provide up, down, logs, lint, test and ci. For push and pull request run the same clean install, formatting, lint, typecheck, unit, integration, recovery, build and both Docker targets as make ci. No network credentials or publishing.
- [x] Run `make ci`. Expect all local checks to exit 0. Record hosted CI separately. Keep real acceptance separate from fixture integration.
- [x] Commit as `ci: verify the browser API journey and both runtime images`.

### Task 14. Delivery documentation

- [ ] Update `THIRD_PARTY_NOTICES.md` against actual pinned versions and rule sources. Keep the README licensing summary current. Record the review outcome before distribution or production deployment.

- [x] Expand `README.md` and create `docs/architecture/overview.md` covering §10. Include three Mermaid diagrams, actual time, assumptions, retention and possible AOF data loss, AI disclosure and honest coding-agent usage.
- [x] Under `docs/decisions/` retain the existing `003-separate-api-and-worker.md` and create `001-modular-monolith.md`, `002-bullmq-and-redis.md`, `004-sse-over-polling.md`, `005-deterministic-review-with-ai-enrichment.md` and `006-job-level-retries.md`. Record context, alternatives, consequences and reconsideration triggers.
- [x] Before the README quick start, disclose the local single-user limit and link to ADR 003. Check the quick start in a clean checkout. Compare documented defaults to .env.example, verify diagram rendering and links and run `git diff --check`. Record unverified capabilities explicitly.
- [x] Commit as `docs: explain the product, operational limits and six decisions`.

## Gate B. Product acceptance record

Keep unchecked until observed. Record the date, revision, outcome and any remaining blockers in `docs/acceptance.md`. Exclude raw reports and secrets.

- [ ] Gate A is closed. For an authorized test project, URL and Start Scan alone yield a fresh pair of reports and a traceable review without a provider key. No prepared inputs or user uploads.
- [ ] A subsequent submission at the same commit produces a new scan and fresh evidence. An overlapping submission returns the existing ID.
- [ ] Reload and worker recovery retain the scan URL. Temporary source and report data are gone after terminal outcomes and crash recovery.
- [ ] The user sees the highest severity, linked actions and a clear AI mode. A provider outage preserves the review. Record any optional live AI verification separately.
- [x] Run `make ci` on the delivery revision and record output. Disclose every open item. Do not mark the product complete while the fresh scan requirement is outstanding.
