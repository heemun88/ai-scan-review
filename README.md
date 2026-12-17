# AI Scan Review

A developer submits a public GitHub URL, follows the scan, and gets a short list of fixes ranked by risk. Each action links back to the findings it addresses. Optional OpenAI notes explain the impact and why a fix helps.

**Start Scan uses simulated findings.** The worker downloads the public repository at the latest default-branch commit into a temporary directory. Every repository gets the same fictional store example. The worker deletes the archive after simulation. It never extracts, executes or analyzes repository files.

## Quick start

Use Make and Docker with Compose v2 and Linux containers. The worker needs access to `api.github.com` and `codeload.github.com`. No API key or environment file is required.

```sh
make up
```

### Walk through the assignment

1. Open [the application](http://127.0.0.1:3000/) and enter `https://github.com/octocat/Hello-World` or another public repository with at least one commit. A trailing `.git` or slash is accepted. Branch, file and pull request URLs are rejected.
2. Click **Start Scan**. The browser opens the scan link. The worker looks up the default branch without GitHub credentials.
3. Follow repository preparation (commit lookup and download), simulated scan, ranking and review generation. Fast stages can pass between updates.
4. Review the six example findings and five ranked actions. The Critical payment key could allow unauthorized refunds. The first action recommends revoking it, auditing recent refunds and loading a replacement from a secret manager.
5. Choose **View evidence** for the upgrade of `@demo/bundle-reader` from `2.3.0` to `2.3.2`. Two advisories share that fix. Use **Clear filters** to see all six findings. Reload the link to reopen the retained report.

The commit SHA identifies the downloaded revision. Source locations, packages and advisory IDs are fictional. With no OpenAI key the report still includes impacts, recommendations and evidence. See [AI and evidence](#ai-and-evidence) to enable and verify generated explanations.

Use `make logs` to follow the API, worker and Redis. Use `make down` to stop them while retaining the Redis volume. When upgrading from the two-queue version, let pending jobs finish and stop the old stack first. Legacy download receipts remain readable. The old demo queue is disconnected.

**Local evaluation only.** Keep the service on loopback. Anyone with access and a scan link can read the retained review. There is no authentication or tenant isolation.

## Product and technical decisions

The first question the report answers is *what should I fix first?* The [review engine](src/modules/review/prioritization.ts) sorts actions by severity, then by the number of findings they address. A stable ID breaks ties. In the example, revoking the Critical payment key comes first. Among High actions, one package upgrade takes priority because it addresses two advisories. Users can inspect the evidence behind that grouping.

| Choice | Why it fits this PoC | Trade-off |
|---|---|---|
| Real GitHub download and [mocked scans](src/modules/scanners/mock.ts) | The assignment permits simulated scans. A fixed example makes the review reproducible, while the API validates URLs locally and the worker handles inaccessible repositories, download limits and upstream failures. | Findings demonstrate the workflow and say nothing about the submitted code. |
| Node.js 24, TypeScript and Fastify | TypeScript shares contracts across the API and worker. Fastify uses route schemas for validation and OpenAPI documentation and serves the plain JavaScript UI. | The API and UI ship together. |
| [One codebase](docs/decisions/001-modular-monolith.md), separate API and worker processes | The API returns a scan ID immediately. The worker handles GitHub requests, retries and optional AI calls independently of the browser connection. | Both processes need compatible job and report formats. |
| [BullMQ and Redis](docs/decisions/002-bullmq-and-redis.md) | The same job holds progress and the final report. BullMQ deduplicates active submissions and recovers stalled work. The PoC only needs temporary links, so it can skip a second database. | Redis is an extra service and retention is bounded. An audit history would need durable storage. |
| [REST and server-sent events](docs/decisions/004-sse-over-polling.md) | Progress flows from server to browser. SSE pushes snapshots over one connection. REST provides the current state on reload or reconnect. | A slow client may skip intermediate stages. Each snapshot contains enough data to render the current view. |
| [Deterministic ranking and optional AI](docs/decisions/005-deterministic-review-with-ai-enrichment.md) | Users get the same priorities and evidence even without a key. The model can explain existing findings but cannot change their rank. | Generated explanations still need human review. |

See the [architecture diagram](docs/architecture/overview.md) and [acceptance checks](docs/acceptance.md) for the full flow and verification results.

## HTTP and live updates

```sh
curl -i http://127.0.0.1:3000/api/scans \
  -H 'Content-Type: application/json' \
  -d '{"repositoryUrl":"https://github.com/octocat/Hello-World"}'
```

The API lowercases the owner and repository name and removes a trailing slash and optional `.git` suffix. Overlapping submissions for that canonical repository reuse the active job. After completion a new submission gets a fresh ID. The worker [retries transient failures](docs/decisions/006-job-level-retries.md) up to twice by default. Once pinned, the commit stays fixed across retries. See [Swagger UI](http://127.0.0.1:3000/docs).

| Route | Contract |
|---|---|
| `GET /health` | Readiness, 503 if Redis is unavailable |
| `GET /docs`, `GET /docs/json` | Interactive documentation and OpenAPI |
| `POST /api/scans` | JSON above, 10 requests/minute per IP. 202 includes id, status, deduplicated and a Location header pointing to the API resource |
| `GET /api/scans/:id` | Current snapshot, including 200 for a failed job. COMPLETED includes the review and simulation disclosure in result.metadata.origin |
| `GET /api/scans/:id/events` | Server-sent events with full JSON snapshots |
| `GET /scans/:id` | Browser view for the same ID |

Replace `<uuid>` with the ID from the POST response or browser link.

```sh
BASE=http://127.0.0.1:3000
ID='<uuid>'
curl -i "$BASE/api/scans/$ID"
curl -N -H 'Accept: text/event-stream' "$BASE/api/scans/$ID/events"
```

New jobs start in `QUEUED`, move to `RUNNING` and may enter `RETRYING` before another attempt. Each SSE `data:` frame replaces the previous snapshot. Close EventSource on `COMPLETED` or `FAILED` to prevent automatic reconnect. Legacy download receipts also close the stream with `DOWNLOADED`. On disconnect the UI checks REST.

HTTP errors use RFC 9457 `application/problem+json` with `code` and `requestId`. Expect 400 for invalid input, 404 for an unknown or expired scan, 429 for submission throttling and 503 for queue unavailability. A GitHub failure after submission appears in the job snapshot under `error.code` and `error.message`.

## Configuration

For local overrides copy [.env.example](.env.example) to an ignored `.env` and run `make up` again to apply changes. Processes validate their settings at startup.

| Scope | Settings and defaults |
|---|---|
| API | `PORT=3000` |
| Both | `LOG_LEVEL=info`, `REDIS_URL=redis://redis:6379` |
| Both | `SCAN_MAX_RETRIES=2`, `SCAN_BACKOFF_DELAY_MS=2000` |
| Both | `SCAN_RETENTION_SECONDS=86400`, `SCAN_MAX_COMPLETED_JOBS=1000`, `SCAN_MAX_FAILED_JOBS=200` |
| Worker | `WORKER_CONCURRENCY=2`, `SCAN_TIMEOUT_SECONDS=300` per attempt |
| Worker and download CLI | `MAX_REPOSITORY_SIZE_MB=100` for both compressed and expanded bytes (MiB) |
| Worker | `MAX_REPORT_BYTES=2097152` per input and for the final serialized result |
| Worker | `AI_ENABLED=true`, `AI_PROVIDER=openai`, `OPENAI_API_KEY=` (optional), `AI_MODEL=gpt-4.1-mini`, `AI_TIMEOUT_MS=30000` |
| Compose only | `WORKER_CPUS=2`, `WORKER_MEMORY_LIMIT=1g`, `WORKER_TEMP_STORAGE_LIMIT=256m` |

Each attempt [downloads](src/infrastructure/github/download.ts) the pinned revision into its own private folder under the worker’s temporary directory. The worker checks the gzip checksum and counts expanded bytes in memory. A failed download prevents the simulated review. A retry downloads the same revision again. The worker removes partial files on download failure and releases the verified archive when simulation ends, before ranking or calling OpenAI. Redis stores no archive or temporary path.

Compose mounts `/tmp` as a shared tmpfs that disappears when the worker container stops. Allow enough space for concurrent archives when changing limits. Outside Compose, a hard process kill can leave temporary files behind.

BullMQ retains terminal jobs and their results in Redis. Cleanup by age and count is lazy, triggered by later finalizations. A busy queue may evict results early and an idle one may retain them longer than a day. Redis uses a volume, no eviction and AOF with fsync every second. A crash can lose recent writes. This is temporary access without durable history.

## AI and evidence

To enable optional explanations, set `OPENAI_API_KEY` in the local `.env` and run `make up` again. Set `AI_ENABLED=false` to keep the review deterministic.

The processor validates both reports against the scan, attempt and pinned commit before producing a deterministic review. Exact duplicates collapse. Conflicting fixes stay visible for manual review. AI can add prose only. With a worker key and AI enabled, one OpenAI request per attempt may send severity counts and up to ten actions with five finding references each. Fields include opaque IDs, severity, source, conflict and manual-review flags. For the built-in simulated findings the worker also sends the locally authored title, description, potential impact and proposed fix. The model explains why the fix helps and how one update can address multiple findings. Repository URLs, commit SHAs, file paths, source code, raw reports, credentials and evidence text are excluded from the model input.

The [OpenAI adapter](src/infrastructure/openai/provider.ts) requests structured output with `store: false` and SDK retries disabled. The worker checks the response schema and all referenced IDs. If the deterministic review itself exceeds the size limit, the job fails with `SIZE_LIMIT`.

Missing credentials, disabled AI, provider failures, invalid references, timeout or excessive output preserve the deterministic review with a reason. For exhausted API credits, the UI and `result.analysis.reason` show `insufficient-quota`. Other OpenAI HTTP 429 responses retain `provider-error`. The processor reserves five seconds for finalization. Check AI explanations against the linked evidence. Schema validation cannot establish truth. A completed job can use either mode. The UI labels generated notes **AI notes by OpenAI** and shows the model. Check `result.analysis.mode` for `AI_ENRICHED` or `DETERMINISTIC` before attributing the explanation to OpenAI.

## Verification and development

Use Node.js 24, npm, Make and a running Docker daemon. Run `make ci` for a clean install, Biome checks, strict typing, Vitest with Redis Testcontainers, compilation and API and worker image builds. For faster iteration after `npm ci`, use `make lint` and `make test`. The [Start Scan test](tests/integration/start-scan.test.ts) exercises HTTP, BullMQ, Redis, worker, SSE and the persisted review with a stub GitHub response.

Two optional tools stay outside the application. `make demo-test` builds an isolated image for offline checks on workshop markers only. See [third-party notices](THIRD_PARTY_NOTICES.md). The standalone `npm run download -- https://github.com/owner/repo` command downloads a public archive to a temporary directory, prints its path and leaves cleanup to the caller. The CLI reads `MAX_REPOSITORY_SIZE_MB=100` and `SCAN_TIMEOUT_SECONDS=300` by default. The worker uses the same limits and manages cleanup automatically.

## How I used coding agents

I used Codex to turn the customer request into a [design](docs/superpowers/specs/2026-12-16-ai-scan-review-design.md) and an [implementation plan](docs/superpowers/plans/2026-12-16-ai-scan-review-implementation.md). I chose the product scope and technical trade-offs. After rereading the assignment, I narrowed the original scanner design to one **Start Scan** flow with simulated findings. The design records why the scope changed, and the plan links each delivered step to its checks.

I split implementation and review into focused tasks. Codex and its subagents worked on the worker, simulated reports, AI integration and automated tests. I asked for explicit tests of failure cases, including a worker crash and exhausted OpenAI credits.

An independent agent review found that a GitHub timeout surfaced as a generic retry failure. Codex preserved the cause through retries and added a [regression test](tests/integration/github.test.ts) that lets a request hang until cancellation. I used the [acceptance results](docs/acceptance.md) to check what the running application actually demonstrated, including the fallback when the live OpenAI account had no credits.

## GitHub diagnostics

Run `docker compose logs -f worker` and match `scanId` to the ID in the scan link. Look for `github.commit` during resolution, `github.archive` for the download and `github.archive.cleaned` after removal of a verified archive. The first two events include the attempt and the last request’s `githubStatus`. A null status means no HTTP response was received. Failures include a safe code and, when available, the requested retry delay in milliseconds. Logs omit repository URLs, response bodies and credentials.

GitHub can return 404 for a private or missing repository. The worker treats HTTP 429 or HTTP 403 with `Retry-After` or `X-RateLimit-Remaining: 0` as rate limiting. Other 403 responses indicate denied access. A 409 can indicate an empty repository. A GitHub request that exceeds the attempt deadline reports `GITHUB_TIMEOUT` after the last retry. Network errors, 408 and server errors use the transient retry budget. The final review screen shows a reason if preparation fails.
