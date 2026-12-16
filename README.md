# AI Scan Review

A developer needs to know what to address first and which findings support the recommendation. This project groups compatible fixes, orders actions by severity and coverage, and keeps the evidence one click away. The intended input is the URL of a public GitHub repository you own.

**Start Scan currently downloads the repository only.** The API enqueues a BullMQ job. The worker pins the default branch commit, downloads its archive from public GitHub without credentials, verifies gzip integrity and removes the temporary archive. You get the commit SHA and compressed size. The worker never extracts files, runs scanners or calls OpenAI. A separate demo worker runs Semgrep and Trivy on two built-in projects. See the [acceptance record](docs/acceptance.md).

**Local, single-user evaluation only.** Keep the service on loopback. Anyone with network access and a scan link can read retained results. There is no authentication or tenant isolation. Concurrent jobs would share the worker, its storage and its access to secrets. See [ADR 003](docs/decisions/003-separate-api-and-worker.md).

Commercial, hosted and distribution rights remain unverified. Semgrep's maintained rules have restrictions on competing products and SaaS use. The demo uses original marker rules. See [third-party notices](THIRD_PARTY_NOTICES.md).

## Quick start

### Start the local stack

Use Docker with Compose v2 and Linux containers. No environment file or provider credentials are required. The worker needs access to api.github.com and codeload.github.com.

```sh
./compose.sh up --build --wait
curl -i http://127.0.0.1:3000/health
curl -i http://127.0.0.1:3000/docs/json
```

Open [the UI](http://127.0.0.1:3000/), enter the URL of a public GitHub repository you own and select **Start Scan**. Follow the download at `/scans/:id`. Reload that link to see the retained receipt or failure. Overlapping submissions for the same repository reuse the active job. After it finishes, submitting again starts a new job.

Alternatively, replace `owner/repo` below with your repository or use [Swagger UI](http://127.0.0.1:3000/docs).

```sh
curl -i http://127.0.0.1:3000/api/scans \
  -H 'Content-Type: application/json' \
  -d '{"repositoryUrl":"https://github.com/owner/repo"}'
```

Expect 200 on both GETs and 202 on a valid POST. Acceptance confirms submission. Check the returned Location for the download outcome. Health checks establish Redis connectivity. Use `make logs` to follow logs and `make down` to stop without deleting the Redis volume. `make up` starts the stack in the background.

### Run the scanners on a built-in project

On the home page choose **demo-markers** or **demo-clean** and select **Run demo**. Semgrep looks for a particular training notice in a JavaScript file. Trivy checks a text file for a fictional workshop token. Expect two findings (Informational and High) or zero, respectively. The severity labels illustrate the review logic. These checks cover no real CVEs or GitHub code.

The dedicated `demo` container consumes the `demos` queue, creates the two files in a private temporary directory and removes it after each attempt. It accepts no file paths, URLs or uploads. The fingerprint stored in the commit field is the first 40 hexadecimal digits of SHA-256 over the serialized fixture files. The API retains the review in Redis and streams progress through the same endpoints used for downloads. Set `AI_ENABLED=false` for a local rules-only review.

Run `make demo-test` to exercise both fixtures in a read-only container without network access after building the image.

### Walk through a synthetic review

Use Node.js 24 and npm at the repository root. This developer-only preview uses in-memory state, synthetic reports and disabled AI. It needs no Docker, Redis, GitHub access or key.

```sh
npm ci
node --import tsx tests/preview.ts
```

1. Open the printed loopback address. The port is random. Enter the single supported example URL `https://github.com/example/scan-review` and select **Start Scan**.
2. Follow Preparing, Scanning, Analyzing findings and Generating review. Reload the scan URL to resume while the preview is running.
3. Inspect the two actions and their linked findings. Expect one Informational and one Unknown. Filter by severity and check that the overall totals stay the same. The deterministic mode shows that AI is disabled.
4. Stop with Ctrl+C. This discards the preview. Commit and tool metadata are synthetic, and this preview does not exercise queue deduplication or recovery.

### Download your public GitHub repository

With Node.js 24 and dependencies installed via `npm ci`, replace `owner/repo` with your repository.

```sh
npm run download -- https://github.com/owner/repo
```

This standalone command prints JSON with the default branch commit `sha` and the local `path` to `source.tar.gz`. It uses public GitHub requests without credentials. It verifies gzip integrity without extracting, executing or scanning files. The API and worker do not use this archive.

The command uses exported shell variables first, then values from an optional `.env` in the project root, then defaults. `MAX_REPOSITORY_SIZE_MB` (default 100 MiB) limits both downloaded and expanded bytes. `SCAN_TIMEOUT_SECONDS` (default 300) covers the whole operation. Failed downloads remove partial files. When finished, delete the printed file and its containing `github-download-*` directory.

## HTTP and live updates

| Route | Contract |
|---|---|
| `GET /health` | Readiness, 503 if Redis is unavailable |
| `GET /docs`, `GET /docs/json` | Interactive documentation and OpenAPI |
| `POST /api/demos` | `{"fixture":"demo-markers"}` or `{"fixture":"demo-clean"}`. Returns 202 with a scan ID and Location |
| `POST /api/scans` | JSON above, 10 requests/minute per IP. 202 includes id, status, deduplicated and a Location header pointing to the API resource |
| `GET /api/scans/:id` | Current snapshot, including 200 for a failed job. DOWNLOADED includes commitSha and archiveBytes. Only COMPLETED includes a review |
| `GET /api/scans/:id/events` | Server-sent events with full JSON snapshots |
| `GET /scans/:id` | Browser view for the same ID |

For example, set `BASE` to `http://127.0.0.1:3000` or the preview origin and `ID` to the UUID at the end of the browser's scan URL. Run during progress or after completion.

```sh
curl -i "$BASE/api/scans/$ID"
curl -N -H 'Accept: text/event-stream' "$BASE/api/scans/$ID/events"
```

Each `data:` frame replaces the previous snapshot. On reconnect read the latest state. Close EventSource on DOWNLOADED, COMPLETED or FAILED to prevent automatic reconnect. On disconnect the UI checks REST. A 404 means unknown or expired. Other problem responses include 400 for invalid input, 429 for throttling and 503 for unavailable dependencies.

## Configuration

For local overrides copy [.env.example](.env.example) to an ignored `.env` and restart Compose. Processes validate their settings at startup. The following limits describe the implemented processing contracts and intended input constraints. Changing settings cannot enable fresh scans.

| Scope | Settings and defaults |
|---|---|
| API | `PORT=3000` |
| Both | `LOG_LEVEL=info`, `REDIS_URL=redis://redis:6379` |
| Both | `SCAN_MAX_RETRIES=2`, `SCAN_BACKOFF_DELAY_MS=2000` |
| Both | `SCAN_RETENTION_SECONDS=86400`, `SCAN_MAX_COMPLETED_JOBS=1000`, `SCAN_MAX_FAILED_JOBS=200` |
| Worker | `WORKER_CONCURRENCY=2`, `SCAN_TIMEOUT_SECONDS=300` per attempt |
| Worker | `MAX_REPOSITORY_SIZE_MB=100` for both compressed and expanded bytes, `MAX_REPORT_BYTES=2097152` per input and for the final serialized result |
| Worker | `AI_ENABLED=true`, `AI_PROVIDER=openai`, `OPENAI_API_KEY=` (optional), `AI_MODEL=gpt-4.1-mini`, `AI_TIMEOUT_MS=30000` |
| Compose only | `WORKER_CPUS=2`, `WORKER_MEMORY_LIMIT=1g`, `WORKER_TEMP_STORAGE_LIMIT=256m` |

The three Compose limits cover the download worker. The demo has concurrency 1, two CPUs, 1 GiB RAM and 128 MiB of temporary storage. Linux tmpfs at `/tmp` uses memory as it fills and disappears on container stop. Verify limits on the target Docker host. For these three settings `./compose.sh` unsets empty exported values, so a nonempty shell override wins, then a nonempty project file value, then the default. Plain `docker compose up --build` also works with defaults, but an exported empty setting masks the corresponding file value.

BullMQ retains terminal jobs and their results in Redis. Cleanup by age and count is lazy, triggered by later finalizations. A busy queue may evict results early and an idle one may retain them longer than a day. Redis uses a volume, no eviction and AOF with fsync every second. A crash can lose recent writes. This is temporary access without durable history.

## AI and evidence

The following applies to the demo worker. Download jobs ignore AI settings.

The processor validates both reports against the scan, attempt and pinned commit before producing a deterministic review. Exact duplicates collapse. Conflicting fixes stay visible for manual review. AI can add prose only. With a worker key and AI enabled, one OpenAI request per attempt may send severity counts and up to ten actions with five finding references each. Fields include opaque IDs, severity, source, conflict and manual-review flags. Repository URLs, source code, raw reports, credentials and evidence text are excluded from the model input.

Missing credentials, disabled AI, provider failures, invalid references, timeout or excessive output preserve the deterministic review with a reason. The processor reserves five seconds for finalization. Check AI explanations against the linked evidence. Schema validation cannot establish truth. The configured model has no live verification here.

## Checks and future upgrades

Use Node 24, npm, Make and a running Docker daemon for `make ci`. It performs a clean install, Biome checks, strict type checking, Vitest including Redis Testcontainers and recovery, TypeScript build and all Docker builds including the offline demo test. After `npm ci`, use `make lint`, `make test` or `npm test -- tests/unit/reports.test.ts`. GitHub Actions is configured for pushes and pull requests. Tests use synthetic inputs and fake providers.

The demo pins Semgrep 1.125.0 and Trivy 0.76.2. Before enabling fresh scans and on each future manual upgrade, review exact worker pins, component licenses, rules and data provenance. Check compatible sanitized report examples with the report tests above. Verify both actual tool versions match the API metadata and review details on an authorized acceptance run. Rules and advisory data can change findings at the same commit.

## Scope and development record

The owner chose fresh evidence, recovery, optional OpenAI and CI beyond the assignment's three-hour mock option. Codex and delegated coding agents helped plan, implement, test, review and document the work. The product's optional model call is independent of that development assistance.

Estimated active time on 16 December 2026 through the CI commit was about **2 h 15 min**, including about **50 min of implementation**. This uses the 14:23 Minsk conversation start, implementation around 15:46, a roughly 16:16–18:04 break and the 18:25 commit. It excludes later documentation and final checks. Parallel agent time is counted once.

Private repositories, OAuth, durable history, cross-scan analytics, step-level retries, conversational AI and custom scoring are deferred.

[Architecture and decisions](docs/architecture/overview.md) · [Design](docs/superpowers/specs/2026-12-16-ai-scan-review-design.md) · [Implementation plan](docs/superpowers/plans/2026-12-16-ai-scan-review-implementation.md)
