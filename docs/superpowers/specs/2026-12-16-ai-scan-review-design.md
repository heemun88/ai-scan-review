# AI Scan Review Experience

Design from 16 December 2026, updated to reflect the delivered PoC.

## Product scope

A developer enters a public GitHub URL and follows one scan link from submission to a prioritized review. The report explains what could go wrong, which action to take first and which findings support it.

The original design explored embedded Semgrep and Trivy execution. The assignment permits mocked scans. We chose a reproducible example so reviewers can compare the same risks and decisions across runs. **Start Scan** downloads a real commit archive and generates fictional findings. The standalone archive CLI and offline tool test described in the [README](../../../README.md#verification-and-development) run independently of this flow.

## User journey

1. Fastify validates the HTTPS repository URL. An accepted submission returns a scan ID and opens the progress page. Concurrent submissions for the same normalized repository reuse the active job.
2. The worker pins the latest default-branch commit, downloads its archive and checks gzip integrity and size. A private, missing or empty repository can pass URL validation and fail here. The user sees the reason on the scan page.
3. The worker creates four example code findings and two dependency findings. Both reports belong to this scan, repository, attempt and revision. The interface identifies the simulation. The worker deletes the archive before analysis, including when simulation is interrupted.
4. The review groups six findings into five actions. The exposed payment key comes first. The package upgrade addresses two advisories. Users can inspect the evidence linked to each action and clear filters to see the full list.
5. Optional OpenAI notes explain the risks and fixes. The report identifies the analysis mode. Reloading the scan URL restores the retained snapshot.

## Contracts and boundaries

| Area | Decision |
|---|---|
| Progress | [REST and SSE](../../../README.md#http-and-live-updates) expose the same snapshot. Fast stages may be skipped. |
| Evidence | The [processor](../../../src/modules/scans/scan.processor.ts) requires both valid reports. It rejects missing, mismatched or oversized inputs and publishes no partial review. |
| Priorities | The [review engine](../../../src/modules/review/review.engine.ts) normalizes severity, deduplicates findings and groups compatible remedies. Higher severity wins, followed by more linked findings and then stable ID. Conflicting fixes require manual review. |
| AI | [Enrichment](../../../src/modules/ai/enrich.ts) sends selected metadata and curated example text. It checks structured output and references. A provider failure leaves the deterministic review and a reason. The model cannot reorder actions. |
| Recovery | Transient errors retry the job under the same ID. Retries reuse a pinned SHA and download a fresh copy for each attempt. Worker stall recovery is separate from the ordinary retry budget. |
| Storage | BullMQ keeps job data and results in Redis with bounded, lazy retention. An expired ID returns HTTP 404. There is no permanent review history. |
| Access | Local, single-user evaluation. Anyone who can reach the API and knows an ID can read its retained report. |

See the [architecture and decisions](../../architecture/overview.md), [implementation checklist](../plans/2026-12-16-ai-scan-review-implementation.md) and [acceptance evidence](../../acceptance.md).
