import { setTimeout as delay } from "node:timers/promises";
import { Redis } from "ioredis";
import { loadConfig, type WorkerConfig } from "./config/config.js";
import { DownloadError, resolveCommit } from "./infrastructure/github/download.js";
import { createOpenAIProvider } from "./infrastructure/openai/provider.js";
import { run } from "./infrastructure/process.js";
import { createScanWorker } from "./infrastructure/queue/worker.js";
import { mockReports } from "./modules/scanners/mock.js";
import { ScanFailure, TransientFailure } from "./modules/scans/index.js";
import { logger } from "./shared/logging.js";

interface WorkerOptions {
  request?: typeof fetch;
  signal?: AbortSignal;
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
      async resolve(repository, signal) {
        try {
          return await resolveCommit(
            `https://github.com/${repository}`,
            withShutdown(signal),
            options.request,
          );
        } catch (error) {
          if (error instanceof DownloadError) {
            if (error.kind === "transient") throw new TransientFailure(error.retryAfterMs);
            if (error.kind === "size") throw new ScanFailure("SIZE_LIMIT");
            if (error.kind === "inaccessible") throw new ScanFailure("REPOSITORY_INACCESSIBLE");
          }
          throw error;
        }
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
  worker.on("failed", (job) =>
    log.warn({
      scanId: job?.id,
      attempt: job?.attemptsStarted,
      durationMs: job && Date.now() - (job.processedOn ?? job.timestamp),
      code: "SCAN_FAILED",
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
