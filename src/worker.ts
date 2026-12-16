import { Redis } from "ioredis";
import { loadConfig, type WorkerConfig } from "./config/config.js";
import { createOpenAIProvider } from "./infrastructure/openai/provider.js";
import { run } from "./infrastructure/process.js";
import { createScanWorker } from "./infrastructure/queue/worker.js";
import type { LlmProvider } from "./modules/ai/index.js";
import type { ScanInput } from "./modules/scans/index.js";
import { logger } from "./shared/logging.js";

export function startWorker(config: WorkerConfig, input: ScanInput, provider?: LlmProvider) {
  const log = logger("worker", config.logLevel);
  const ai =
    provider ??
    (config.aiEnabled && config.openaiApiKey
      ? createOpenAIProvider(config.openaiApiKey)
      : undefined);
  const worker = createScanWorker(config, input, ai);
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

// Until a real input is available, monitor Redis without claiming any jobs.
if (import.meta.main)
  await run("worker", async () => {
    const config = loadConfig("worker");
    const log = logger("worker", config.logLevel);
    log.warn({ code: "SCAN_UNAVAILABLE" });
    const redis = new Redis(config.redisUrl);
    redis.on("error", () => log.warn({ code: "QUEUE_UNAVAILABLE" }));
    if (process.argv.includes("--healthcheck")) {
      setTimeout(() => process.exit(1), 2000);
      process.exit((await redis.ping()) === "PONG" ? 0 : 1);
    }
    return {
      async close() {
        redis.disconnect();
      },
    };
  });
