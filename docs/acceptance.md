# Acceptance record

**16 December 2026 · Product acceptance blocked**

The [design](superpowers/specs/2026-12-16-ai-scan-review-design.md) requires fresh evidence from a URL alone. The local stack now accepts a valid submission with HTTP 202 and queues a public repository download. The worker verifies gzip integrity, deletes the temporary archive and returns the pinned commit and compressed size. A `DOWNLOADED` receipt provides no scanner evidence. Scanner execution remains open. The 503 observations below describe earlier revisions. The [standalone download command](../README.md#download-your-public-github-repository) only saves an archive. The [implementation plan](superpowers/plans/2026-12-16-ai-scan-review-implementation.md) keeps both gates open.

## Built-in demo acceptance

On 16 December 2026 both POST /api/demos jobs completed through Compose, BullMQ and Redis with AI disabled. Semgrep 1.125.0 and Trivy 0.76.2 each found one training marker in demo-markers. The review returned two actions and a highest severity of High. The demo-clean review had zero findings. Both checks ran again without network access in make ci, including cleanup and failure checks. The 184 Vitest tests passed. This covers the two built-in examples only. URL submissions still produce download receipts.

## Observed locally

On 16 December 2026, selecting **Start Scan** in a browser against the local Compose stack for `octocat/Hello-World` produced a `DOWNLOADED` receipt for commit `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d` (265 compressed bytes). Reloading the page restored the receipt. No `github-download-*` directory remained in the worker’s `/tmp`. This run exercised live GitHub retrieval only. No security checks ran.

### Earlier revisions

| Revision | Scope | Outcome |
|---|---|---|
| `0ca90ea` | Compose | Health and OpenAPI JSON returned 200, valid submission returned 503. Worker CPU, RAM and tmpfs defaults and overrides were checked locally, including concurrent load. Host support elsewhere remains unverified. |
| `6f2cfff` UI included in `0468d96` | Developer preview | Desktop and 375 px layouts checked using synthetic data. The example produces two actions linked to one Informational and one Unknown finding. |
| `97a1ccf` | Temporary storage | Synthetic attempts covered overlap, completion, failure, timeout, retry, graceful close and startup reclamation with a supplied set of abandoned owners. Retained output remained accessible. |
| `0468d96` | Clean local clone | README Compose startup passed. Health returned OK, OpenAPI listed scan paths, submission returned 503 with `SCAN_UNAVAILABLE`, and the stack shut down cleanly. |
| `0468d96` | Local `make ci` | Passed 149 tests in 15 files. Clean install, Biome, strict type checking, TypeScript build and API and worker image builds passed. A separate temporary mutation confirmed the journey assertions detect a broken example. |
| `bc881c5` | Independent delivery check | Local `make ci` exited 0. All 149 tests passed across 15 files. Biome, strict type checking, TypeScript compilation and both Docker image builds passed. |

A passing fixture journey cannot close either gate. The suite exercises the HTTP and SSE path through Redis and the worker with injected inputs, including active deduplication, delayed retries, a killed test worker, pinned revision recovery, API restart, expiry and linked results. Parser tests use synthetic examples only. AI checks use missing credentials, disabled mode or test doubles, including invalid references, time and size limits. No live OpenAI request or hosted GitHub Actions run was verified.

## Outstanding evidence

- **Gate A.** Supply the missing production input capability. Record exact tool versions, rules and data provenance, check compatible sanitized real reports, and verify both versions in the API and browser. See the [release checklist](../THIRD_PARTY_NOTICES.md). No license clearance is recorded.
- **Temporary data.** Integrate attempt storage with real work. Establish which prior sessions have stopped before reclamation. Verify source and raw report removal after success, failure, timeout, retry, graceful shutdown and worker loss while keeping active or uncertain owners safe. Confirm final reviews remain readable.
- **Gate B.** On an authorized project, demonstrate a fresh keyless run using only the URL and Start Scan. Check matching evidence, linked actions, highest severity, AI mode, provider outage fallback and the same URL after reload and recovery. Overlap must reuse the active ID. A later submission at the same commit must produce a new ID and fresh evidence.
