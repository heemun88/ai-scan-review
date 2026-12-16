# AI Scan Review

Enter a public GitHub URL to explore a prioritized security review. **Start Scan uses simulated findings.** The worker looks up the latest default-branch commit on GitHub. Every repository gets the same fictional store example. No repository files are downloaded or analyzed by the application.

## Quick start

Use Docker with Compose v2 and Linux containers. The worker needs access to api.github.com. No API key or environment file is required.

```sh
make up
```

Open [the application](http://127.0.0.1:3000/), enter `https://github.com/octocat/Hello-World` or your public repository URL and click **Start Scan**. Follow progress, then reload the scan link to reopen the report. An inaccessible or empty repository cannot produce a review.

Expect six findings and five actions. Start with the fictional payment credential marked Critical. Open the suggested package upgrade to see why it covers two advisories. Source locations, package names, versions and advisory IDs are examples. The commit SHA identifies the lookup only.

Use `make logs` to follow the API, worker and Redis. Use `make down` to stop them while retaining the Redis volume. When upgrading from the two-queue version, let pending jobs finish and stop the old stack first. Legacy download receipts remain readable. The old demo queue is disconnected.

**Local evaluation only.** Keep the service on loopback. Anyone with access and a scan link can read the retained review. There is no authentication or tenant isolation.

## HTTP and live updates

```sh
curl -i http://127.0.0.1:3000/api/scans \
  -H 'Content-Type: application/json' \
  -d '{"repositoryUrl":"https://github.com/octocat/Hello-World"}'
```

Overlapping submissions reuse the active job. After completion a new submission gets a fresh ID. The worker retries transient failures within the configured budget. See [Swagger UI](http://127.0.0.1:3000/docs).

| Route | Contract |
|---|---|
| `GET /health` | Readiness, 503 if Redis is unavailable |
| `GET /docs`, `GET /docs/json` | Interactive documentation and OpenAPI |
| `POST /api/scans` | JSON above, 10 requests/minute per IP. 202 includes id, status, deduplicated and a Location header pointing to the API resource |
| `GET /api/scans/:id` | Current snapshot, including 200 for a failed job. COMPLETED includes the review and simulation disclosure in result.metadata.origin |
| `GET /api/scans/:id/events` | Server-sent events with full JSON snapshots |
| `GET /scans/:id` | Browser view for the same ID |

For example, set `BASE` to `http://127.0.0.1:3000` and `ID` to the UUID at the end of the browser's scan URL. Run during progress or after completion.

```sh
curl -i "$BASE/api/scans/$ID"
curl -N -H 'Accept: text/event-stream' "$BASE/api/scans/$ID/events"
```

Each `data:` frame replaces the previous snapshot. On reconnect read the latest state. Close EventSource on DOWNLOADED, COMPLETED or FAILED to prevent automatic reconnect. On disconnect the UI checks REST. A 404 means unknown or expired. Other problem responses include 400 for invalid input, 429 for throttling and 503 for unavailable dependencies.

## Configuration

For local overrides copy [.env.example](.env.example) to an ignored `.env` and restart Compose. Processes validate their settings at startup.

| Scope | Settings and defaults |
|---|---|
| API | `PORT=3000` |
| Both | `LOG_LEVEL=info`, `REDIS_URL=redis://redis:6379` |
| Both | `SCAN_MAX_RETRIES=2`, `SCAN_BACKOFF_DELAY_MS=2000` |
| Both | `SCAN_RETENTION_SECONDS=86400`, `SCAN_MAX_COMPLETED_JOBS=1000`, `SCAN_MAX_FAILED_JOBS=200` |
| Worker | `WORKER_CONCURRENCY=2`, `SCAN_TIMEOUT_SECONDS=300` per attempt |
| Worker | `MAX_REPORT_BYTES=2097152` per input and for the final serialized result |
| Worker | `AI_ENABLED=true`, `AI_PROVIDER=openai`, `OPENAI_API_KEY=` (optional), `AI_MODEL=gpt-4.1-mini`, `AI_TIMEOUT_MS=30000` |
| Compose only | `WORKER_CPUS=2`, `WORKER_MEMORY_LIMIT=1g`, `WORKER_TEMP_STORAGE_LIMIT=256m` |

BullMQ retains terminal jobs and their results in Redis. Cleanup by age and count is lazy, triggered by later finalizations. A busy queue may evict results early and an idle one may retain them longer than a day. Redis uses a volume, no eviction and AOF with fsync every second. A crash can lose recent writes. This is temporary access without durable history.

## AI and evidence

To enable optional explanations, set `OPENAI_API_KEY` in the local `.env` and run `make up` again. Set `AI_ENABLED=false` to keep the review deterministic.

The processor validates both reports against the scan, attempt and pinned commit before producing a deterministic review. Exact duplicates collapse. Conflicting fixes stay visible for manual review. AI can add prose only. With a worker key and AI enabled, one OpenAI request per attempt may send severity counts and up to ten actions with five finding references each. Fields include opaque IDs, severity, source, conflict and manual-review flags. For the built-in simulated findings the worker also sends the locally authored title, description, potential impact and proposed fix. The model explains why the fix helps and how one update can address multiple findings. Repository URLs, commit SHAs, file paths, source code, raw reports, credentials and evidence text are excluded from the model input.

Missing credentials, disabled AI, provider failures, invalid references, timeout or excessive output preserve the deterministic review with a reason. The processor reserves five seconds for finalization. Check AI explanations against the linked evidence. Schema validation cannot establish truth. The configured model has no live verification here.

## Verification and development

Use Node.js 24, npm, Make and a running Docker daemon. Run `make ci` for a clean install, Biome checks, strict typing, Vitest with Redis Testcontainers, compilation and API and worker image builds. For faster iteration after `npm ci`, use `make lint` and `make test`. The [Start Scan test](tests/integration/start-scan.test.ts) exercises HTTP, BullMQ, Redis, worker, SSE and the persisted review with a stub GitHub response.

Two optional tools stay outside the application. `make demo-test` builds an isolated image for offline checks on workshop markers only. See [third-party notices](THIRD_PARTY_NOTICES.md). The standalone `npm run download -- https://github.com/owner/repo` command downloads a public archive to a temporary directory, prints its path and leaves cleanup to the caller. `MAX_REPOSITORY_SIZE_MB` applies to this command.

Codex and delegated coding agents helped plan, implement, test, review and document the project. Mocked scans keep the exercise reproducible across repositories. Real repository analysis, private repository access and durable history are outside this PoC.

[Architecture and decisions](docs/architecture/overview.md) · [Acceptance checks](docs/acceptance.md)

### GitHub diagnostics

Run `docker compose logs -f worker` and match `scanId` to the ID in the scan link. Each commit lookup emits a `github.commit` event with the attempt and `githubStatus`. A null status means no HTTP response was received. Failures include a safe code and, when available, the requested retry delay in milliseconds. Logs omit repository URLs, response bodies and credentials.

GitHub can return 404 for a private or missing repository. A 403 with quota or retry headers and a 429 indicate rate limiting. Other 403 responses indicate denied access. A 409 can indicate an empty repository. Network errors, 408 and server errors use the transient retry budget. The final review screen shows a reason if the lookup fails.
