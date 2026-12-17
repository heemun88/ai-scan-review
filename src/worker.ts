import { setTimeout as delay } from "node:timers/promises";
import { Redis } from "ioredis";
import { loadConfig, type WorkerConfig } from "./config/config.js";
import { DownloadError, resolveCommit } from "./infrastructure/github/download.js";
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

export function githubResolver(
  log: Pick<ReturnType<typeof logger>, "info" | "warn">,
  request = fetch,
  withShutdown: (signal: AbortSignal) => AbortSignal = (signal) => signal,
): ScanInput["resolve"] {
  return async (repository, signal, { scanId, attempt }) => {
    const context = { event: "github.commit", scanId, attempt };
    let githubStatus: number | null = null;
    const active = withShutdown(signal);
    try {
      const sha = await resolveCommit(
        `https://github.com/${repository}`,
        active,
        async (url, opts) => {
          const response = await request(url, opts);
          githubStatus = response.status;
          return response;
        },
      );
      log.info({ ...context, githubStatus });
      return sha;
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
