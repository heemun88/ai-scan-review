# AI Scan Review implementation plan

Delivery checklist for the [design](../specs/2026-12-16-ai-scan-review-design.md) of 16 December 2026, updated for the submitted scope.

The initial plan considered live scanner execution and an interim download-only worker. The delivered flow uses a pinned GitHub archive download and a simulated report pair. The earlier live-scanner milestones are outside the assignment scope. New submissions use one review queue.

## Implementation and regression checks

- [x] Build the API and worker from one strict TypeScript project. Validate role-specific [configuration](../../../src/config/config.ts) with [configuration tests](../../../tests/unit/config.test.ts).
- [x] Validate URLs, rate-limit submissions and expose OpenAPI and problem responses. Check [HTTP behavior](../../../tests/integration/http.test.ts) and [URL handling](../../../tests/unit/submission.test.ts).
- [x] Keep job identity, progress and terminal results in Redis. Verify [active-job deduplication](../../../tests/integration/queue.test.ts) and [event delivery](../../../tests/integration/events.test.ts).
- [x] Connect the [worker](../../../src/worker.ts) to GitHub commit resolution, temporary archive download and cleanup. Check [GitHub failures](../../../tests/integration/github.test.ts), [retries](../../../tests/integration/retries.test.ts) and [worker crash recovery](../../../tests/integration/recovery.test.ts).
- [x] Generate [fixed examples](../../../src/modules/scanners/mock.ts), validate [report pairs](../../../tests/unit/reports.test.ts) and test [grouping and ranking](../../../tests/unit/review.test.ts).
- [x] Add optional OpenAI explanations. Exercise [input selection and fallback](../../../tests/unit/ai.test.ts) and [review modes](../../../tests/integration/journey.test.ts) with controlled responses.
- [x] Connect the form, progress, evidence filters and reload behavior. Exercise the [UI](../../../tests/integration/ui.test.ts) and the [Start Scan flow](../../../tests/integration/start-scan.test.ts).
- [x] Package the local stack with [Compose](../../../docker-compose.yml), wire [CI](../../../.github/workflows/ci.yml) to the [Makefile](../../../Makefile) and document [acceptance checks](../../acceptance.md).

## Verification limits

The automated suite uses controlled GitHub and OpenAI responses. The [recorded results](../../acceptance.md) distinguish those checks from live service calls and browser observations. A successful live OpenAI response remains unverified.
