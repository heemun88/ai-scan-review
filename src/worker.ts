import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Redis } from "ioredis";
import { loadConfig, type WorkerConfig } from "./config/config.js";
import {
  DownloadError,
  downloadRepository,
  resolveCommit,
} from "./infrastructure/github/download.js";
import { createOpenAIProvider } from "./infrastructure/openai/provider.js";
import { run } from "./infrastructure/process.js";
import { createScanWorker } from "./infrastructure/queue/worker.js";
import { mockReports } from "./modules/scanners/mock.js";
import {
  failureMessages,
  ScanFailure,
  type ScanInput,
  TransientFailure,
} from "./modules/scans/index.js";
import { logger } from "./shared/logging.js";

interface WorkerOptions {
  request?: typeof fetch;
  directory?: string;
  signal?: AbortSignal;
}

function lookupFailure(error: DownloadError, status: number | null) {
  if (error.kind === "transient") {
    const limited = status === 429 || status === 403;
    return new TransientFailure(
      error.retryAfterMs,
      limited ? "GITHUB_RATE_LIMITED" : "GITHUB_UNAVAILABLE",
    );
  }
  if (error.kind === "size") return new ScanFailure("SIZE_LIMIT");
  if (status === 404) return new ScanFailure("REPOSITORY_INACCESSIBLE");
  if (status === 401 || status === 403) return new ScanFailure("GITHUB_ACCESS_DENIED");
  if (status === 409) return new ScanFailure("GITHUB_CONFLICT");
  if (status && status >= 300 && status < 400) return new ScanFailure("GITHUB_REDIRECT");
  return new ScanFailure("GITHUB_INVALID_RESPONSE");
}

type GitHubLog = Pick<ReturnType<typeof logger>, "info" | "warn">;

async function githubOperation<T>(
  log: GitHubLog,
  context: { event: "github.commit" | "github.archive"; scanId: string; attempt: number },
  signal: AbortSignal,
  active: AbortSignal,
  request: typeof fetch,
  operation: (get: typeof fetch) => Promise<T>,
) {
  let githubStatus: number | null = null;
  try {
    const result = await operation(async (url, opts) => {
      githubStatus = null;
      const response = await request(url, opts);
      githubStatus = response.status;
      return response;
    });
    log.info({ ...context, githubStatus });
    return result;
  } catch (error) {
    if (!(error instanceof DownloadError)) throw error;
    const shuttingDown = active.aborted && !signal.aborted;
    const failure = signal.aborted
      ? new TransientFailure(0, "GITHUB_TIMEOUT")
      : shuttingDown
        ? new TransientFailure()
        : lookupFailure(error, githubStatus);
    log.warn({
      ...context,
      githubStatus,
      code: shuttingDown ? "LOOKUP_ABORTED" : failure.code,
      retryAfterMs: error.retryAfterMs || undefined,
    });
    throw failure;
  }
}

export function githubResolver(
  log: GitHubLog,
  request = fetch,
  withShutdown: (signal: AbortSignal) => AbortSignal = (signal) => signal,
): ScanInput["resolve"] {
  return (repository, signal, { scanId, attempt }) => {
    const active = withShutdown(signal);
    return githubOperation(
      log,
      { event: "github.commit", scanId, attempt },
      signal,
      active,
      request,
      (get) => resolveCommit(`https://github.com/${repository}`, active, get),
    );
  };
}

export function startWorker(config: WorkerConfig, options: WorkerOptions = {}) {
  const log = logger("worker", config.logLevel);
  const withShutdown = (signal: AbortSignal) =>
    options.signal ? AbortSignal.any([signal, options.signal]) : signal;
  const provider =
    config.aiEnabled && config.openaiApiKey ? createOpenAIProvider(config.openaiApiKey) : undefined;
  const worker = createScanWorker(
    config,
    {
      resolve: githubResolver(log, options.request, withShutdown),
      async prepare({ repository, commitSha, scanId, attempt }, signal) {
        const active = withShutdown(signal);
        const { path } = await githubOperation(
          log,
          { event: "github.archive", scanId, attempt },
          signal,
          active,
          options.request ?? fetch,
          (request) =>
            downloadRepository(`https://github.com/${repository}`, {
              commitSha,
              request,
              signal: active,
              directory: options.directory,
              timeoutMs: config.scanTimeoutSeconds * 1000,
              maxBytes: config.maxRepositorySizeMb * 1048576,
            }),
        );
        return {
          async [Symbol.asyncDispose]() {
            await rm(dirname(path), { recursive: true, force: true, maxRetries: 3 });
            log.info({ event: "github.archive.cleaned", scanId, attempt });
          },
        };
      },
      async reports(context, signal) {
        try {
          return await mockReports(context, withShutdown(signal));
        } catch (error) {
          if (options.signal?.aborted) throw new TransientFailure();
          throw error;
        }
      },
    },
    provider && {
      generate: (facts, request) =>
        provider.generate(facts, { ...request, signal: withShutdown(request.signal) }),
    },
  );
  worker.on("error", () => log.warn({ code: "QUEUE_UNAVAILABLE" }));
  worker.on("completed", (job) =>
    log.info({
      scanId: job.id,
      attempt: job.attemptsStarted,
      durationMs: Date.now() - (job.processedOn ?? job.timestamp),
    }),
  );
  worker.on("failed", (job, error) =>
    log.warn({
      scanId: job?.id,
      attempt: job?.attemptsStarted,
      durationMs: job && Date.now() - (job.processedOn ?? job.timestamp),
      code: Object.hasOwn(failureMessages, error.message) ? error.message : "SCAN_FAILED",
    }),
  );
  return worker;
}

if (import.meta.main)
  await run("worker", async () => {
    const config = loadConfig("worker");
    const log = logger("worker", config.logLevel);
    if (process.argv.includes("--healthcheck")) {
      const redis = new Redis(config.redisUrl);
      redis.on("error", () => log.warn({ code: "QUEUE_UNAVAILABLE" }));
      setTimeout(() => process.exit(1), 2000);
      process.exit((await redis.ping()) === "PONG" ? 0 : 1);
    }
    const controller = new AbortController();
    const worker = startWorker(config, { signal: controller.signal });
    log.info("Review worker started");
    return {
      async close() {
        // Give active reviews time to finish, then cancel remaining I/O.
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          // BullMQ can still be waiting for Redis during an offline shutdown.
          const closed = await Promise.race([
            worker.close().then(() => true),
            delay(4300, false, { ref: false }),
          ]);
          if (!closed) log.warn({ code: "QUEUE_UNAVAILABLE" });
        } finally {
          clearTimeout(timer);
        }
      },
    };
  });
