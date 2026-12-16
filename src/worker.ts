import { rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Redis } from "ioredis";
import { loadConfig, type WorkerConfig } from "./config/config.js";
import { DownloadError, downloadRepository } from "./infrastructure/github/download.js";
import { run } from "./infrastructure/process.js";
import { createJobWorker } from "./infrastructure/queue/worker.js";
import { ScanFailure, TransientFailure } from "./modules/scans/index.js";
import { logger } from "./shared/logging.js";

interface WorkerOptions {
  request?: typeof fetch;
  directory?: string;
  signal?: AbortSignal;
}

export function startWorker(config: WorkerConfig, options: WorkerOptions = {}) {
  const log = logger("worker", config.logLevel);
  const worker = createJobWorker(config, "download", async ({ repository, commitSha, pin }) => {
    try {
      const { path } = await downloadRepository(`https://github.com/${repository}`, {
        ...options,
        commitSha,
        pin,
        maxBytes: config.maxRepositorySizeMb * 1048576,
        timeoutMs: config.scanTimeoutSeconds * 1000,
      });
      try {
        return { archiveBytes: (await stat(path)).size };
      } finally {
        await rm(dirname(path), { recursive: true, force: true });
      }
    } catch (error) {
      if (error instanceof DownloadError) {
        if (error.kind === "transient") throw new TransientFailure(error.retryAfterMs);
        if (error.kind === "size") throw new ScanFailure("SIZE_LIMIT");
        if (error.kind === "inaccessible") throw new ScanFailure("REPOSITORY_INACCESSIBLE");
      }
      throw error;
    }
  });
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
    log.info("Download worker started");
    return {
      async close() {
        // Leave time for archive cleanup before the process shutdown deadline.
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
