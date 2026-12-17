# Acceptance checks

The assignment allows mocked scans. The [application](../README.md) downloads a temporary archive of the public default branch and uses the same fictional store example for every successful scan. The SHA identifies the revision returned by GitHub. All findings and file locations are simulated.

## Assignment coverage

The assignment asks for a small product experience with a Node.js and TypeScript backend. It explicitly allows simulated scans. The table maps each requirement to a way to inspect the delivered behavior.

| Requirement | Where to verify |
|---|---|
| Node.js and TypeScript backend | [Node.js version and scripts](../package.json), [Fastify API](../src/api.ts), [worker](../src/worker.ts) |
| Submit a GitHub URL and start a scan | [Submission route](../src/modules/scans/routes.ts), [Start Scan test](../tests/integration/start-scan.test.ts) |
| Follow progress | [Snapshot stream](../src/infrastructure/http/sse.ts) and the scan link returned by the UI |
| Review meaningful findings | [Example risks and fixes](../src/modules/scanners/mock.ts), [report UI](../public/review.js) |
| Understand priorities and next actions | [Action ordering](../src/modules/review/prioritization.ts), linked evidence and [optional AI notes](../README.md#ai-and-evidence) |
| Explain decisions and agent use | [Product and technical decisions](../README.md#product-and-technical-decisions), [coding agents](../README.md#how-i-used-coding-agents) |

## Reproduce the user journey

Run `make up` from the project root and open [Scan Review](http://127.0.0.1:3000/). The worker needs access to api.github.com and codeload.github.com. An OpenAI key is optional.

| Step | Expected result |
|---|---|
| Enter `https://example.com/owner/repo` and click **Start Scan**. | The API returns HTTP 400. The form explains the GitHub URL requirement. |
| Submit `https://github.com/octocat/Hello-World`. | HTTP 202 returns a scan ID. The browser opens `/scans/<id>` and shows the simulation notice. |
| Follow the scan. | The UI shows progress through repository preparation, simulated scanning, ranking and review generation. Fast stages can pass between updates. |
| Open the completed review. | Six findings map to five actions. The highest priority explains the potential refund risk and recommends revoking the fictional payment key, auditing refunds and replacing the credential. |
| Inspect the package upgrade. | One upgrade addresses two advisories. Each can be traced to its sample evidence. |
| Reload the scan link. | The same ID and recommendations remain available while Redis retains the result. |
| Submit the same URL again. | An active scan reuses its ID. A submission after completion gets a new ID. |

## Verify archive cleanup

Follow `docker compose logs -f worker` for the submitted scan ID. A successful first attempt records `github.commit`, `github.archive` and `github.archive.cleaned`. After the worker becomes idle, `docker compose exec worker find /tmp -name 'github-download-*'` should print nothing. The [download tests](../tests/unit/download.test.ts) cover partial transfers and the [worker tests](../tests/integration/github.test.ts) check the archive during simulation and its removal on completion and cancellation.

## Verify AI behavior

Open `/api/scans/<id>` using the UUID in the browser link. Check `result.analysis` on a completed review. To change the worker configuration, edit the local `.env`, run `make up` and start a new scan.

| Condition | Expected result |
|---|---|
| AI enabled, no key | `DETERMINISTIC` with `missing-key` |
| `AI_ENABLED=false` | `DETERMINISTIC` with `disabled` |
| OpenAI reports exhausted credits | `DETERMINISTIC` with `insufficient-quota`. The UI explains the billing issue. |
| Provider returns an unknown finding or action ID | `DETERMINISTIC` with `invalid-output` |
| OpenAI returns valid, linked explanations within the limits | `AI_ENRICHED` with provider, model, summary and explanations. The UI credits OpenAI. |

## Earlier results before archive downloads · 16 December 2026

**Docker Compose and live GitHub.** A jsdom form submission to the running API and worker rejected a non-GitHub URL with HTTP 400 and accepted `https://github.com/heemun88/invest.git` with HTTP 202. GitHub returned commit `4e981662b5a651213af57cbdb5b71a8e1756de96`. The UI received SSE progress, displayed the completed review and restored the same top recommendation after reload. The six simulated findings comprised one Critical, two High, two Medium and one Low. An earlier run with AI disabled also completed for `octocat/Hello-World`.

**Live OpenAI.** The worker reported `insufficient-quota`. The review completed with deterministic priorities and recommendations. Successful AI enrichment was verified with controlled responses only. A successful live model response remains unverified.

## Browser checks

The embedded browser exercised the form, progress and completed report against local Compose using `https://github.com/heemun88/invest.git`. The tested viewports were 320×568, 375×667, 390×844, 720×900, 721×900, 768×1024, 1024×768 and 1440×900 CSS pixels. No page had horizontal overflow at those sizes. Selecting **View evidence** for the package upgrade showed two of six findings. **Clear filters** restored all six.

At 320 px the URL placeholder was clipped and the Informational label wrapped within the word. The sticky simulation notice occupied a substantial part of the small screen. Reaching linked evidence could require additional scrolling. These checks used resized browser viewports and did not cover physical devices.

## Local verification · 17 December 2026

A separate Compose stack with AI disabled downloaded `heemun88/ai-scan-review` at `d768e652ca819b5d30e4e056f6881083124f37e9`. The archive was present during simulation and the temporary directory was gone after completion. For a second scan, a forced worker container restart during simulation cleared the tmpfs. BullMQ recovered the same job on attempt two at the pinned revision. Both reviews contained six simulated findings.

All 201 tests across 20 files passed. Biome, TypeScript checks, compilation and Compose configuration validation passed. The running stack reported all three services healthy. The API returned `{"status":"ok"}` at `/health`. The OpenAPI paths matched the health, submission, snapshot and event routes documented in the [README](../README.md#http-and-live-updates).

To repeat the automated checks, use Node.js 24 and Docker. Run `npm ci`, `make lint`, `make test` and `npm run build`. Integration tests use temporary Redis containers and controlled GitHub and AI responses.

| Coverage | Tests |
|---|---|
| Submission, SSE and retained report | [Start Scan](../tests/integration/start-scan.test.ts), [UI](../tests/integration/ui.test.ts) |
| Grouping and prioritization | [Mock findings](../tests/unit/mock.test.ts), [Review engine](../tests/unit/review.test.ts) |
| Active job deduplication, retries and worker crash recovery | [Queue](../tests/integration/queue.test.ts), [Retries](../tests/integration/retries.test.ts), [Recovery](../tests/integration/recovery.test.ts) |
| GitHub timeouts, rate limits and inaccessible repositories | [GitHub](../tests/integration/github.test.ts) |
| AI input, validated output and fallback reasons | [AI](../tests/unit/ai.test.ts), [End-to-end modes](../tests/integration/journey.test.ts) |
